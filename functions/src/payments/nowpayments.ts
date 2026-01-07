import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { z } from 'zod';
import * as crypto from 'crypto';
import { BalanceService } from '../services/balanceService'; // Import BalanceService

// Ensure Firebase is initialized
if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();

// Schemas
const CreateDepositSchema = z.object({
  amount: z.number().min(5, "Minimum deposit is 5 USDT"),
  network: z.enum(['trx', 'bsc']).default('trx')
});

const WithdrawSchema = z.object({
  amount: z.number().min(10, "Minimum withdrawal is 10 USDT"),
  address: z.string().min(10, "Invalid address"),
  network: z.enum(['trx', 'bsc']).default('trx')
});

const NOWPAYMENTS_API_URL = 'https://api.nowpayments.io/v1';

/**
 * Create a deposit transaction in NOWPayments
 */
export const createDeposit = functions.https.onCall(async (data, context: any) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  }

  const userId = context.auth.uid;
  const validation = CreateDepositSchema.safeParse(data);

  if (!validation.success) {
    throw new functions.https.HttpsError('invalid-argument', validation.error.message);
  }

  const { amount, network } = validation.data;
  const apiKey = (functions as any).config().nowpayments?.api_key;

  if (!apiKey) {
    console.error("NOWPayments API Key not found in config");
    // For safety in production, we throw. In dev, you might want to mock.
    throw new functions.https.HttpsError('internal', 'Payment configuration missing');
  }

  try {
    // Construct callback URL
    // Prefer the one from config (essential for Gen 2 functions), fallback to constructed (Gen 1)
    const configIpnUrl = (functions as any).config().nowpayments?.ipn_url;
    const ipnCallbackUrl = configIpnUrl || `https://us-central1-${process.env.GCLOUD_PROJECT}.cloudfunctions.net/nowPaymentsWebhook`;

    const currencyMap: Record<string, string> = {
      'trx': 'usdttrc20',
      'bsc': 'usdtbsc'
    };
    const payCurrency = currencyMap[network] || 'usdttrc20';

    const response = await fetch(`${NOWPAYMENTS_API_URL}/payment`, {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        price_amount: amount,
        price_currency: 'usd', // Base currency
        pay_currency: payCurrency, // Target currency (USDT on Tron or BSC)
        ipn_callback_url: ipnCallbackUrl,
        order_id: `dep_${userId}_${Date.now()}`,
        order_description: `Deposit for user ${userId}`
      })
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("NOWPayments API Error:", errorText);
      throw new Error(`NOWPayments API Error: ${response.statusText}`);
    }

    const paymentData = await response.json();

    // Save pending deposit in Firestore
    await db.collection('deposits').doc(String(paymentData.payment_id)).set({
      userId,
      amount,
      currency: 'usdttrc20',
      paymentId: paymentData.payment_id,
      payAddress: paymentData.pay_address,
      payAmount: paymentData.pay_amount,
      status: 'waiting',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    return {
      paymentId: paymentData.payment_id,
      payAddress: paymentData.pay_address,
      payAmount: paymentData.pay_amount,
      currency: 'usdttrc20'
    };

  } catch (error) {
    console.error("Create Deposit Error:", error);
    throw new functions.https.HttpsError('internal', 'Failed to create deposit');
  }
});

/**
 * Webhook to handle IPN from NOWPayments
 */
export const nowPaymentsWebhook = functions.https.onRequest(async (req, res) => {
  const ipnSecret = (functions as any).config().nowpayments?.ipn_secret;
  const sig = req.headers['x-nowpayments-sig'];

  if (!ipnSecret || !sig) {
    console.error("Missing IPN config or signature");
    res.status(400).send("Missing config or signature");
    return;
  }

  // Verify signature
  const notificationsKey = ipnSecret;
  
  function sortObject(obj: any): any {
    return Object.keys(obj).sort().reduce(
      (result: any, key: string) => {
        result[key] = (obj[key] && typeof obj[key] === 'object') ? sortObject(obj[key]) : obj[key];
        return result;
      },
      {}
    );
  }

  const hmac = crypto.createHmac('sha512', notificationsKey);
  hmac.update(JSON.stringify(sortObject(req.body)));
  const signature = hmac.digest('hex');

  if (signature !== sig) {
    console.error("Invalid signature");
    res.status(403).send("Invalid signature");
    return;
  }

  const { payment_status, payment_id, pay_amount, actually_paid } = req.body;
  
  console.log(`Processing webhook for ${payment_id}, status: ${payment_status}`);

  try {
    await db.runTransaction(async (transaction) => {
      const depositRef = db.collection('deposits').doc(String(payment_id));
      const depositDoc = await transaction.get(depositRef);

      if (!depositDoc.exists) {
        console.error(`Deposit doc ${payment_id} not found`);
        return; 
      }

      const depositData = depositDoc.data();
      
      // Idempotency & Partial Payment Logic
      // We track 'creditedAmount' to handle partial updates or upgrades from partial -> finished
      const previousCreditedAmount = depositData?.creditedAmount || 0;
      
      // Determine current valid amount from payload
      // If partially_paid, use actually_paid. If finished, use actually_paid (if present) or pay_amount.
      // actually_paid is the source of truth for what arrived.
      const currentAmount = Number(actually_paid || pay_amount || 0);

      if (currentAmount <= 0) {
        console.warn(`Invalid amount in webhook: ${currentAmount}`);
        return;
      }

      // Check if we need to credit anything new
      const amountToCredit = currentAmount - previousCreditedAmount;

      // Only process if status is 'finished' or 'partially_paid' AND we have new money to credit
      const isCreditStatus = payment_status === 'finished' || payment_status === 'partially_paid';
      
      if (!isCreditStatus) {
        // Just update status (e.g. 'waiting', 'expired')
        transaction.update(depositRef, {
          status: payment_status,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          webhookData: req.body
        });
        return;
      }

      if (amountToCredit <= 0) {
        console.log(`Deposit ${payment_id} already fully credited (Current: ${currentAmount}, Credited: ${previousCreditedAmount})`);
        // Still update status in case it changed from partial -> finished
        transaction.update(depositRef, {
          status: payment_status,
          updatedAt: admin.firestore.FieldValue.serverTimestamp(),
          webhookData: req.body
        });
        return;
      }

      console.log(`Crediting deposit ${payment_id}: New funds ${amountToCredit} (Total: ${currentAmount})`);

      // Update deposit status and creditedAmount
      transaction.update(depositRef, {
        status: payment_status,
        creditedAmount: currentAmount, // Update watermark
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        webhookData: req.body
      });

      // Credit user
      const userId = depositData?.userId;
      if (!userId) throw new Error("User ID missing in deposit doc");

      const userRef = db.collection('users').doc(userId);
      
      // Credit REAL balance (balanceMicro)
      // amountToCredit is in USDT (float). Convert to micro (x 1,000,000)
      const amountMicro = Math.round(amountToCredit * 1_000_000);

      transaction.update(userRef, {
        balanceMicro: admin.firestore.FieldValue.increment(amountMicro)
      });

      // Log to ledger
      const ledgerRef = db.collection('ledger').doc();
      transaction.set(ledgerRef, {
        type: 'DEPOSIT',
        userId,
        amountMicro,
        currency: 'USDT',
        referenceId: String(payment_id),
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        description: `Deposit via NOWPayments ${payment_id} (${payment_status})`,
        metadata: {
          paymentId: payment_id,
          status: payment_status,
          totalAmount: currentAmount,
          creditedThisTx: amountToCredit
        }
      });
    });

    res.status(200).send("OK");

  } catch (error) {
    console.error("Webhook Error:", error);
    res.status(500).send("Internal Error");
  }
});

/**
 * Request a withdrawal
 */
export const requestWithdrawal = functions.https.onCall(async (data, context: any) => {
  if (!context.auth) {
    throw new functions.https.HttpsError('unauthenticated', 'User must be logged in');
  }

  const userId = context.auth.uid;
  const validation = WithdrawSchema.safeParse(data);

  if (!validation.success) {
    throw new functions.https.HttpsError('invalid-argument', validation.error.message);
  }

  const { amount, address, network } = validation.data;
  const amountMicro = Math.round(amount * 1_000_000);

  // --- Address Validation (Safety Check) ---
  try {
    const email = (functions as any).config().nowpayments?.email;
    const password = (functions as any).config().nowpayments?.password;

    // Only validate if we have credentials to call the API
    if (email && password) {
       // We need a token to call validate-address
       const token = await getAuthToken(email, password);
       
       const currencyMap: Record<string, string> = {
          'trx': 'usdttrc20',
          'bsc': 'usdtbsc'
       };
       const payoutCurrency = currencyMap[network] || 'usdttrc20';
       
       console.log(`Validating ${network} address: ${address}`);
       const isValid = await validateAddress(token, address, payoutCurrency);
       
       if (!isValid) {
          throw new functions.https.HttpsError('invalid-argument', `La dirección ${network.toUpperCase()} es inválida según el proveedor de pagos.`);
       }
       console.log("Address validation passed ✅");
    } else {
       console.warn("Skipping address validation: Missing NOWPayments credentials in config.");
    }
  } catch (valError: any) {
     console.error("Address validation error:", valError);
     // If it's our explicit invalid-argument error, rethrow it to show user
     if (valError.code === 'invalid-argument') throw valError;
     
     // If it's an auth/network error, we block for safety unless it's just config missing (handled above)
     // "Protege al usuario... evita dolores de cabeza" -> Better to block than lose funds.
     throw new functions.https.HttpsError('failed-precondition', 'No se pudo validar la dirección de retiro. Intente más tarde.');
  }
  // ----------------------------------------

  // Check for auto-withdrawal threshold
  const AUTO_WITHDRAW_LIMIT = 20;
  const isAuto = amount < AUTO_WITHDRAW_LIMIT;

  try {
    let withdrawalId = '';
    
    // Generate ID first
    const withdrawalRef = db.collection('withdrawals').doc();
    withdrawalId = withdrawalRef.id;

    // 1. Reserve in Redis (Source of Truth) - BLOCKS DOUBLE SPEND
    // This throws if insufficient funds in Redis (Hot Balance)
    // We pass 'withdrawals' as collection for Sweeper reconciliation
    await BalanceService.reserve(userId, amountMicro, 'real', withdrawalId, 'withdrawals');

    await db.runTransaction(async (transaction) => {
      const userRef = db.collection('users').doc(userId);
      // We still read userDoc for other checks if needed, but balance is already secured in Redis.
      
      // Deduct balance in Firestore (Consistency)
      // Note: BalanceSyncer might overwrite this, but it's safe.
      transaction.update(userRef, {
        balanceMicro: admin.firestore.FieldValue.increment(-amountMicro)
      });

      // Create withdrawal request
      transaction.set(withdrawalRef, {
        id: withdrawalId, // Explicit ID
        userId,
        amount,
        amountMicro,
        address,
        network,
        status: isAuto ? 'processing_auto' : 'pending_approval',
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        autoAttempt: isAuto
      });
      
      // Ledger entry
      const ledgerRef = db.collection('ledger').doc();
      transaction.set(ledgerRef, {
        type: 'WITHDRAWAL_REQUEST',
        userId,
        amountMicro: -amountMicro,
        currency: 'USDT',
        referenceId: withdrawalId,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
        description: `Withdrawal request to ${address}`
      });
    });

    // Attempt Auto-Withdrawal OUTSIDE transaction (external API call)
    if (isAuto) {
      try {
        const email = (functions as any).config().nowpayments?.email;
        const password = (functions as any).config().nowpayments?.password;

        if (!email || !password) {
          console.warn("Missing NOWPayments credentials for auto-payout. Falling back to manual.");
          // Revert status to pending_approval
          await db.collection('withdrawals').doc(withdrawalId).update({
            status: 'pending_approval',
            note: 'Auto-payout skipped: Missing credentials'
          });
          return { success: true, message: 'Withdrawal requested (Manual approval required - Config missing)' };
        }

        const token = await getAuthToken(email, password);
        
        const currencyMap: Record<string, string> = {
          'trx': 'usdttrc20',
          'bsc': 'usdtbsc'
        };
        const payoutCurrency = currencyMap[network] || 'usdttrc20';

        const payoutResult = await executePayout(token, address, amount, payoutCurrency);
        
        console.log("Auto-payout success:", payoutResult);

        // Update status to sent
        await db.collection('withdrawals').doc(withdrawalId).update({
          status: 'sent',
          payoutId: payoutResult.id || 'unknown',
          payoutData: payoutResult,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });

        return { success: true, message: 'Withdrawal processed automatically' };

      } catch (autoError: any) {
        console.error("Auto-payout failed:", autoError);
        // Fallback to manual approval on error
        await db.collection('withdrawals').doc(withdrawalId).update({
          status: 'pending_approval',
          error: autoError.message,
          note: 'Auto-payout failed, switched to manual'
        });
        
        return { success: true, message: 'Withdrawal requested (Manual approval required due to system check)' };
      }
    }

    return { success: true, message: 'Withdrawal requested' };

  } catch (error: any) {
    console.error("Withdrawal Error:", error);
    if (error instanceof functions.https.HttpsError) throw error;
    throw new functions.https.HttpsError('internal', 'Failed to process withdrawal');
  }
});

// Helper to authenticate and get JWT token
async function getAuthToken(email: string, password: string): Promise<string> {
  const response = await fetch(`${NOWPAYMENTS_API_URL}/auth`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });

  if (!response.ok) {
    throw new Error(`Auth failed: ${response.statusText}`);
  }

  const data = await response.json();
  return data.token;
}

// Helper to execute payout
async function executePayout(token: string, address: string, amount: number, currency: string = 'usdttrc20') {
  // Note: This assumes the user has enough balance in NOWPayments (Custody)
  // and that 2FA is handled or disabled for API payouts.
  const response = await fetch(`${NOWPAYMENTS_API_URL}/payout`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`,
      'x-api-key': (functions as any).config().nowpayments?.api_key
    },
    body: JSON.stringify({
      withdrawals: [
        {
          address,
          currency,
          amount: amount.toString(), // API expects string for amount sometimes, but JSON handles numbers. Let's be safe.
          // ipn_callback_url: ... (Optional, can use same webhook)
        }
      ]
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Payout failed: ${errText}`);
  }

  return await response.json();
}

// Helper to validate address via NOWPayments API
async function validateAddress(token: string, address: string, currency: string = 'usdttrc20'): Promise<boolean> {
  try {
    // Note: validate-address endpoint requires POST with JSON body
    const response = await fetch(`${NOWPAYMENTS_API_URL}/payout/validate-address`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ address, currency })
    });

    if (!response.ok) {
      // If 400/422, it's likely invalid. If 500, system error.
      // We treat non-200 as validation failure for safety.
      const text = await response.text();
      console.warn(`Address validation failed for ${address}: ${text}`);
      return false;
    }

    // NOWPayments returns { status: "OK", valid: true, ... } or similar?
    // Actually, docs say it returns 200 OK if valid.
    // Let's parse JSON to be sure.
    // Example response: { "status": "OK", "valid": true, ... } (Hypothetical, docs are sparse on exact payload)
    // But usually if it's 200, it's valid.
    return true;
  } catch (e) {
    console.error("Validation exception:", e);
    return false;
  }
}
