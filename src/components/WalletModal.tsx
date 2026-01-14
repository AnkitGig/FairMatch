import { useWallet } from '@/lib/store';
import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useUserBalance } from '@/hooks/useUserBalance';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog';
import { Wallet as WalletIcon, ArrowDownToLine, ArrowUpFromLine, Loader2, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { db } from '@/lib/firebase';
import { createDeposit, requestWithdrawal, DepositResponse } from '@/lib/payment-service';
import { useLanguage } from '@/contexts/LanguageContext';


export default function WalletModal() {
  const { modalOpen, closeModal } = useWallet();
  const { user } = useAuth();
  const { t } = useLanguage();
  const [amount, setAmount] = useState<string>('');
  const [withdrawAddress, setWithdrawAddress] = useState('');
  const [network, setNetwork] = useState<'trx' | 'bsc'>('trx');
  const [mode, setMode] = useState<'deposit' | 'withdraw'>('deposit');
  const [loading, setLoading] = useState(false);
  const [depositData, setDepositData] = useState<DepositResponse | null>(null);
  const [hasTronLink, setHasTronLink] = useState(false);
  const [tronAddress, setTronAddress] = useState<string>('');
  const [tronConnecting, setTronConnecting] = useState(false);
  const [tronWalletType, setTronWalletType] = useState<string>('');
  const [hasMetaMask, setHasMetaMask] = useState(false);
  const [bscAddress, setBscAddress] = useState<string>('');
  const [bscConnecting, setBscConnecting] = useState(false);

  // Balance en tiempo real desde Firestore
  const { balanceMicro } = useUserBalance();
  const balance = balanceMicro / 1_000000;

  useEffect(() => {
    const detect = () => {
      const w = window as any;
      
      // Enhanced Tron wallet detection
      let tronWalletDetected = false;
      let tronAddr = '';
      let walletType = '';

      // Check for TronLink
      if (w.tronWeb && w.tronWeb.defaultAddress && w.tronWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.tronWeb.defaultAddress.base58;
        walletType = 'TronLink';
      } else if (w.tronLink) {
        tronWalletDetected = true;
        tronAddr = w.tronLink?.tronWeb?.defaultAddress?.base58 || w.tronWeb?.defaultAddress?.base58 || '';
        walletType = 'TronLink';
      }
      // Check for Klever Wallet
      else if (w.kleverWeb && w.kleverWeb.defaultAddress && w.kleverWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.kleverWeb.defaultAddress.base58;
        walletType = 'Klever';
      } else if (w.isKlever) {
        tronWalletDetected = true;
        const addr = w.kleverWeb?.defaultAddress?.base58 || '';
        tronAddr = addr;
        walletType = 'Klever';
      }
      // Check for TokenPocket
      else if (w.tron && w.tron.tronWeb && w.tron.tronWeb.defaultAddress && w.tron.tronWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.tron.tronWeb.defaultAddress.base58;
        walletType = 'TokenPocket';
      }
      // Check for BitKeep
      else if (w.bitkeep && w.bitkeep.tronWeb && w.bitkeep.tronWeb.defaultAddress && w.bitkeep.tronWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.bitkeep.tronWeb.defaultAddress.base58;
        walletType = 'BitKeep';
      }
      // Check for Trust Wallet (mobile)
      else if (w.trustwallet && w.trustwallet.tronWeb && w.trustwallet.tronWeb.defaultAddress && w.trustwallet.tronWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.trustwallet.tronWeb.defaultAddress.base58;
        walletType = 'Trust Wallet';
      }
      // Generic tronWeb detection
      else if (w.tronWeb && w.tronWeb.ready && w.tronWeb.defaultAddress && w.tronWeb.defaultAddress.base58) {
        tronWalletDetected = true;
        tronAddr = w.tronWeb.defaultAddress.base58;
        walletType = 'TRON Web';
      }

      setHasTronLink(tronWalletDetected);
      setTronAddress(tronAddr);
      setTronWalletType(walletType);

      // MetaMask/BSC detection
      if (w.ethereum && w.ethereum.isMetaMask) {
        setHasMetaMask(true);
        // Try to get current account
        w.ethereum.request({ method: 'eth_accounts' }).then((accounts: string[]) => {
          if (accounts.length > 0) {
            setBscAddress(accounts[0]);
          } else {
            setBscAddress('');
          }
        }).catch(() => {
          setBscAddress('');
        });
      } else {
        setHasMetaMask(false);
        setBscAddress('');
      }
    };

    detect();
    const onLoad = () => setTimeout(detect, 500);
    window.addEventListener('tronLink#initialized', detect as EventListener);
    window.addEventListener('load', onLoad as EventListener);
    
    // Listen for MetaMask account changes
    const w = window as any;
    if (w.ethereum) {
      w.ethereum.on('accountsChanged', (accounts: string[]) => {
        setBscAddress(accounts.length > 0 ? accounts[0] : '');
      });
    }
    
    const poll = setInterval(detect, 2000);
    return () => {
      window.removeEventListener('tronLink#initialized', detect as EventListener);
      window.removeEventListener('load', onLoad as EventListener);
      clearInterval(poll);
    };
  }, []);

  const connectBsc = async () => {
    const w = window as any;
    try {
      setBscConnecting(true);
      if (!w.ethereum || !w.ethereum.isMetaMask) {
        toast.error(t('wallet.installMetamask') || 'Please install MetaMask');
        return;
      }

      // Request account access
      const accounts = await w.ethereum.request({ method: 'eth_requestAccounts' });
      
      if (accounts.length > 0) {
        setBscAddress(accounts[0]);
        setHasMetaMask(true);
        
        // Try to switch to BSC network
        try {
          await w.ethereum.request({
            method: 'wallet_switchEthereumChain',
            params: [{ chainId: '0x38' }], // BSC Mainnet
          });
        } catch (switchError: any) {
          // This error code indicates that the chain has not been added to MetaMask
          if (switchError.code === 4902) {
            try {
              await w.ethereum.request({
                method: 'wallet_addEthereumChain',
                params: [
                  {
                    chainId: '0x38',
                    chainName: 'BNB Smart Chain',
                    nativeCurrency: {
                      name: 'BNB',
                      symbol: 'BNB',
                      decimals: 18,
                    },
                    rpcUrls: ['https://bsc-dataseed.binance.org/'],
                    blockExplorerUrls: ['https://bscscan.com/'],
                  },
                ],
              });
            } catch (addError) {
              console.error('Error adding BSC network:', addError);
            }
          }
        }
        
        toast.success(t('wallet.bscConnected') || 'BSC wallet connected');
      } else {
        toast.error(t('wallet.bscAuthRequired') || 'Please authorize MetaMask');
      }
    } catch (err: any) {
      console.error('BSC connect error', err);
      toast.error(err?.message || t('wallet.bscConnectError') || 'Failed to connect BSC wallet');
    } finally {
      setBscConnecting(false);
    }
  };

  const connectTron = async () => {
    const w = window as any;
    try {
      setTronConnecting(true);
      
      let connected = false;
      let addr = '';

      // Try TronLink first
      if (w.tronLink && typeof w.tronLink.request === 'function') {
        await w.tronLink.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.tronWeb?.defaultAddress?.base58 || w.tronLink?.tronWeb?.defaultAddress?.base58 || w.tronWeb?.address?.base58 || '';
        if (addr) {
          setTronWalletType('TronLink');
          connected = true;
        }
      }
      // Try Klever Wallet
      else if (w.kleverWeb && typeof w.kleverWeb.request === 'function') {
        await w.kleverWeb.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.kleverWeb?.defaultAddress?.base58 || '';
        if (addr) {
          setTronWalletType('Klever');
          connected = true;
        }
      }
      // Try TokenPocket
      else if (w.tron && w.tron.tronWeb && typeof w.tron.tronWeb.request === 'function') {
        await w.tron.tronWeb.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.tron.tronWeb?.defaultAddress?.base58 || '';
        if (addr) {
          setTronWalletType('TokenPocket');
          connected = true;
        }
      }
      // Try BitKeep
      else if (w.bitkeep && w.bitkeep.tronWeb && typeof w.bitkeep.tronWeb.request === 'function') {
        await w.bitkeep.tronWeb.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.bitkeep.tronWeb?.defaultAddress?.base58 || '';
        if (addr) {
          setTronWalletType('BitKeep');
          connected = true;
        }
      }
      // Try Trust Wallet
      else if (w.trustwallet && w.trustwallet.tronWeb && typeof w.trustwallet.tronWeb.request === 'function') {
        await w.trustwallet.tronWeb.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.trustwallet.tronWeb?.defaultAddress?.base58 || '';
        if (addr) {
          setTronWalletType('Trust Wallet');
          connected = true;
        }
      }
      // Generic tronWeb
      else if (w.tronWeb && typeof w.tronWeb.request === 'function') {
        await w.tronWeb.request({ method: 'tron_requestAccounts' });
        await new Promise((res) => setTimeout(res, 800));
        addr = w.tronWeb?.defaultAddress?.base58 || '';
        if (addr) {
          setTronWalletType('TRON Web');
          connected = true;
        }
      }

      if (connected && addr) {
        setTronAddress(addr);
        setHasTronLink(true);
        toast.success(`${tronWalletType || 'TRON wallet'} connected`);
      } else {
        // Check which wallets are available but not connected
        const availableWallets = [];
        if (w.tronLink) availableWallets.push('TronLink');
        if (w.kleverWeb || w.isKlever) availableWallets.push('Klever');
        if (w.tron?.tronWeb) availableWallets.push('TokenPocket');
        if (w.bitkeep?.tronWeb) availableWallets.push('BitKeep');
        if (w.trustwallet?.tronWeb) availableWallets.push('Trust Wallet');
        
        if (availableWallets.length > 0) {
          toast.error(`Please authorize ${availableWallets.join(', ')}`);
        } else {
          toast.error(t('wallet.installTronlink') || 'Please install a TRON wallet (TronLink, Klever, TokenPocket, etc.)');
        }
      }
    } catch (err: any) {
      console.error('Tron connect error', err);
      toast.error(err?.message || t('wallet.tronConnectError') || 'Failed to connect TRON wallet');
    } finally {
      setTronConnecting(false);
    }
  };

  const handleDeposit = async () => {
    if (!user) {
      toast.error(t('wallet.loginRequired'));
      return;
    }

    const usdt = parseFloat(amount);
    if (isNaN(usdt) || usdt < 5) {
      toast.error(t('wallet.minDeposit'));
      return;
    }

    setLoading(true);
    try {
      const result = await createDeposit(usdt, network);
      setDepositData(result);
      toast.success(t('wallet.orderCreated'));
    } catch (error: any) {
      console.error('Error en depósito:', error);
      toast.error(error.message || t('wallet.createError'));
    } finally {
      setLoading(false);
    }
  };

  const handleWithdraw = async () => {
    if (!user) {
      toast.error(t('wallet.loginRequired'));
      return;
    }

    const usdt = parseFloat(amount);
    if (isNaN(usdt) || usdt < 10) {
      toast.error(t('wallet.minWithdraw'));
      return;
    }

    if (usdt > balance) {
      toast.error(t('wallet.insufficientFunds'));
      return;
    }

    // Validation based on network
    if (network === 'trx') {
      if (!withdrawAddress.startsWith('T') || withdrawAddress.length !== 34) {
        toast.error(t('wallet.invalidTron'));
        return;
      }
    } else if (network === 'bsc') {
      if (!withdrawAddress.startsWith('0x') || withdrawAddress.length !== 42) {
        toast.error(t('wallet.invalidBsc'));
        return;
      }
    }

    setLoading(true);
    try {
      await requestWithdrawal(usdt, withdrawAddress, network);
      toast.success(t('wallet.withdrawSuccess'));
      setAmount('');
      setWithdrawAddress('');
      closeModal();
    } catch (error: any) {
      console.error('Error en retiro:', error);
      toast.error(error.message || t('wallet.withdrawError'));
    } finally {
      setLoading(false);
    }
  };

  const resetDeposit = () => {
    setDepositData(null);
    setAmount('');
  };

  return (
    <Dialog open={modalOpen} onOpenChange={(open) => {
      if (!open) resetDeposit();
      closeModal();
    }}>
      <DialogContent className="bg-[#1a1f2e] border-[#2a3142] text-white sm:max-w-[850px]">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-xl">
            <WalletIcon className="w-6 h-6 text-[#00e701]" />
            {t('wallet.title')} (USDT {network === 'trx' ? 'TRC-20' : 'BEP-20'})
          </DialogTitle>
          <DialogDescription className="hidden">
            {t('wallet.manageDesc')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-6 py-4">
          {/* Balance */}
          <div className="bg-[#0f1218] border border-[#2a3142] rounded-lg p-4 text-center">
            <p className="text-sm text-gray-400 mb-2">{t('wallet.realBalance')}</p>
            <p className="text-3xl font-bold text-[#00e701]">{balance.toFixed(2)} USDT</p>
          </div>

          {/* Mode Selector */}
          <div className="flex gap-2">
            <Button
              onClick={() => { setMode('deposit'); resetDeposit(); }}
              variant={mode === 'deposit' ? 'default' : 'outline'}
              disabled={loading}
              className={`flex-1 ${
                mode === 'deposit'
                  ? 'bg-[#00e701] text-black hover:bg-[#00c001]'
                  : '!bg-transparent border-[#2a3142] hover:border-[#00e701] text-white'
              }`}
            >
              <ArrowDownToLine className="w-4 h-4 mr-2" />
              {t('wallet.deposit')}
            </Button>
            <Button
              onClick={() => { setMode('withdraw'); resetDeposit(); }}
              variant={mode === 'withdraw' ? 'default' : 'outline'}
              disabled={loading}
              className={`flex-1 ${
                mode === 'withdraw'
                  ? 'bg-[#00e701] text-black hover:bg-[#00c001]'
                  : '!bg-transparent border-[#2a3142] hover:border-[#00e701] text-white'
              }`}
            >
              <ArrowUpFromLine className="w-4 h-4 mr-2" />
              {t('wallet.withdraw')}
            </Button>
          </div>

          {/* Network Selector */}
          {!depositData && (
            <div className="space-y-2">
              <label className="text-sm font-medium text-gray-400">{t('wallet.network')}</label>
              <div className="flex gap-2">
                <Button
                  onClick={() => setNetwork('trx')}
                  variant={network === 'trx' ? 'default' : 'outline'}
                  disabled={loading}
                  className={`flex-1 ${
                    network === 'trx'
                      ? 'bg-red-500/20 border-red-500 text-red-500 hover:bg-red-500/30'
                      : 'bg-[#0f1218] border-[#2a3142] text-gray-400 hover:text-white'
                  }`}
                >
                  Tron (TRC20)
                </Button>
                <Button
                  onClick={() => setNetwork('bsc')}
                  variant={network === 'bsc' ? 'default' : 'outline'}
                  disabled={loading}
                  className={`flex-1 ${
                    network === 'bsc'
                      ? 'bg-yellow-500/20 border-yellow-500 text-yellow-500 hover:bg-yellow-500/30'
                      : 'bg-[#0f1218] border-[#2a3142] text-gray-400 hover:text-white'
                  }`}
                >
                  BNB Chain (BEP20)
                </Button>
              </div>
              {network === 'bsc' && (
                <div className="mt-2">
                  {hasMetaMask ? (
                    <div className="flex items-center gap-2">
                      <Input
                        readOnly
                        value={bscAddress || t('wallet.bscNotConnected') || ''}
                        className="bg-[#0f1218] border-[#2a3142] text-white font-mono text-xs"
                      />
                      {bscAddress && (
                        <Button
                          size="icon"
                          variant="outline"
                          className="border-[#2a3142] hover:bg-[#2a3142]"
                          onClick={() => {
                            navigator.clipboard.writeText(bscAddress);
                            toast.success(t('wallet.addressCopied'));
                          }}
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                      )}
                      {!bscAddress && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="border-[#2a3142] hover:bg-[#2a3142] text-yellow-500"
                          onClick={connectBsc}
                          disabled={bscConnecting}
                        >
                          {bscConnecting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                          ) : (
                            'Connect'
                          )}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-yellow-500">
                      {t('wallet.installMetamask') || 'Please install MetaMask to deposit BNB/BEP20 tokens'}
                    </p>
                  )}
                </div>
              )}
              {network === 'trx' && (
                <div className="mt-2">
                  {hasTronLink ? (
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <Input
                          readOnly
                          value={tronAddress || t('wallet.tronNotAuthorized') || ''}
                          placeholder={tronWalletType ? `${tronWalletType} not connected` : 'TRON wallet not connected'}
                          className="bg-[#0f1218] border-[#2a3142] text-white font-mono text-xs"
                        />
                        {tronAddress && (
                          <Button
                            size="icon"
                            variant="outline"
                            className="border-[#2a3142] hover:bg-[#2a3142]"
                            onClick={() => {
                              navigator.clipboard.writeText(tronAddress);
                              toast.success(t('wallet.addressCopied'));
                            }}
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                        )}
                        {!tronAddress && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-[#2a3142] hover:bg-[#2a3142] text-red-500"
                            onClick={connectTron}
                            disabled={tronConnecting}
                          >
                            {tronConnecting ? (
                              <Loader2 className="h-4 w-4 animate-spin" />
                            ) : (
                              'Connect'
                            )}
                          </Button>
                        )}
                      </div>
                      {tronWalletType && (
                        <p className="text-xs text-gray-400">
                          Connected via: {tronWalletType}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      <p className="text-sm text-yellow-500">
                        {t('wallet.installTronlink') || 'Please install a TRON wallet to deposit TRX/TRC20 tokens'}
                      </p>
                      <div className="text-xs text-gray-400 space-y-1">
                        <p>Supported wallets:</p>
                        <ul className="list-disc list-inside space-y-1">
                          <li>TronLink (Browser Extension)</li>
                          <li>Klever Wallet (Browser/Mobile)</li>
                          <li>TokenPocket (Browser/Mobile)</li>
                          <li>BitKeep (Browser/Mobile)</li>
                          <li>Trust Wallet (Mobile)</li>
                        </ul>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Deposit/Withdraw Section */}
          {mode === 'deposit' && depositData ? (
            <div className="space-y-4 animate-in fade-in slide-in-from-bottom-4">
              <div className="p-4 bg-[#0f1218] border border-[#2a3142] rounded-lg text-center">
                <p className="text-sm text-gray-400 mb-1">{t('wallet.sendExactly')}</p>
                <p className="text-2xl font-bold text-[#00e701]">{depositData.payAmount} USDT</p>
              </div>
              
              <div className="space-y-2">
                <label className="text-sm font-medium text-gray-400">
                  {t('wallet.depositAddress')} ({network === 'trx' ? 'TRC-20' : 'BEP-20'})
                </label>
                <div className="flex items-center gap-2">
                  <Input 
                    readOnly 
                    value={depositData.payAddress} 
                    className="bg-[#0f1218] border-[#2a3142] text-white font-mono text-xs"
                  />
                  <Button size="icon" variant="outline" className="border-[#2a3142] hover:bg-[#2a3142]" onClick={() => {
                    navigator.clipboard.writeText(depositData.payAddress);
                    toast.success(t('wallet.addressCopied'));
                  }}>
                    <Copy className="h-4 w-4" />
                  </Button>
                </div>
              </div>
              
              <div className="text-xs text-yellow-500 bg-yellow-500/10 p-3 rounded border border-yellow-500/20">
                ⚠️ {t('wallet.warning')} {network === 'trx' ? 'Tron (TRC-20)' : 'BNB Chain (BEP-20)'}. 
                {t('wallet.autoCredit')}
              </div>

              <Button variant="ghost" className="w-full text-gray-400 hover:text-white" onClick={resetDeposit}>
                {t('wallet.generateNew')}
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="space-y-2">
                <label className="text-sm font-medium text-gray-400">{t('wallet.amount')}</label>
                <Input
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  placeholder="0.00"
                  min={0}
                  disabled={loading}
                  className="bg-[#0f1218] border-[#2a3142] text-white text-lg"
                />
              </div>

              {mode === 'withdraw' && (
                <div className="space-y-2">
                  <label className="text-sm font-medium text-gray-400">
                    {t('wallet.destinationAddress')} ({network === 'trx' ? 'TRC-20' : 'BEP-20'})
                  </label>
                  <Input
                    value={withdrawAddress}
                    onChange={(e) => setWithdrawAddress(e.target.value)}
                    placeholder={network === 'trx' ? "T..." : "0x..."}
                    disabled={loading}
                    className="bg-[#0f1218] border-[#2a3142] text-white font-mono"
                  />
                </div>
              )}

              <Button
                onClick={mode === 'deposit' ? handleDeposit : handleWithdraw}
                disabled={!amount || parseFloat(amount) <= 0 || loading || !user}
                className="w-full bg-[#00e701] hover:bg-[#00c001] text-black font-bold text-lg py-6"
              >
                {loading ? (
                  <>
                    <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                    {t('wallet.processing')}
                  </>
                ) : mode === 'deposit' ? (
                  <>
                    <ArrowDownToLine className="w-5 h-5 mr-2" />
                    {t('wallet.generateAddress')}
                  </>
                ) : (
                  <>
                    <ArrowUpFromLine className="w-5 h-5 mr-2" />
                    {t('wallet.requestWithdrawal')}
                  </>
                )}
              </Button>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
