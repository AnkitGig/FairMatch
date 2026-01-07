import { useState, useEffect, useCallback } from 'react';
import { toast } from 'sonner';
import { useLanguage } from '@/contexts/LanguageContext';

declare global {
  interface Window {
    tronWeb?: any;
    tronLink?: any;
  }
}

export function useTronLink() {
  const { t } = useLanguage();
  const [isConnected, setIsConnected] = useState(false);
  const [address, setAddress] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [hasTronLink, setHasTronLink] = useState(false);
  const [network, setNetwork] = useState('');

  const connect = useCallback(async () => {
    const w = window as any;
    try {
      setIsLoading(true);
      
      if (w.tronLink?.request) {
        await w.tronLink.request({ method: 'tron_requestAccounts' });
      } else if (w.tronWeb?.request) {
        await w.tronWeb.request({ method: 'tron_requestAccounts' });
      } else {
        throw new Error(t('wallet.installTronlink') || 'Please install TronLink');
      }

      // Small delay to allow provider to populate address
      await new Promise((res) => setTimeout(res, 800));
      
      const tronWeb = w.tronWeb || (w.tronLink && w.tronLink.tronWeb);
      const addr = tronWeb?.defaultAddress?.base58 || '';
      const net = tronWeb?.fullNode?.host || '';

      if (addr) {
        setAddress(addr);
        setNetwork(net.includes('shasta') ? 'TestNet' : net.includes('nile') ? 'Nile TestNet' : 'MainNet');
        setIsConnected(true);
        // Save connection state
        localStorage.setItem('tronlink_connected', 'true');
        toast.success(t('wallet.tronConnected') || 'Tron wallet connected');
        return addr;
      } else {
        throw new Error(t('wallet.tronAuthRequired') || 'Please authorize the site in TronLink');
      }
    } catch (error: any) {
      console.error('Tron connect error', error);
      const errorMessage = error?.message || t('wallet.tronConnectError') || 'Failed to connect Tron wallet';
      toast.error(errorMessage);
      throw error;
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  const disconnect = useCallback(() => {
    setAddress('');
    setIsConnected(false);
    setNetwork('');
    localStorage.removeItem('tronlink_connected');
    toast.info(t('wallet.tronDisconnected') || 'Tron wallet disconnected');
  }, [t]);

  const checkTronLink = useCallback(() => {
    const w = window as any;
    const detected = !!(w.tronWeb || w.tronLink);
    setHasTronLink(detected);
    
    if (detected) {
      const tronWeb = w.tronWeb || (w.tronLink && w.tronLink.tronWeb);
      const addr = tronWeb?.defaultAddress?.base58 || '';
      const net = tronWeb?.fullNode?.host || '';
      
      setAddress(addr);
      setIsConnected(!!addr);
      setNetwork(net.includes('shasta') ? 'TestNet' : net.includes('nile') ? 'Nile TestNet' : 'MainNet');
    } else {
      setAddress('');
      setIsConnected(false);
      setNetwork('');
    }
  }, []);

  useEffect(() => {
    // Check if already connected from previous session
    const wasConnected = localStorage.getItem('tronlink_connected') === 'true';
    
    const onTronLinkInitialized = () => {
      checkTronLink();
      // Auto-connect if was previously connected
      if (wasConnected) {
        connect().catch(console.error);
      }
    };

    // Initial check
    checkTronLink();
    
    // Set up event listeners
    window.addEventListener('tronLink#initialized', onTronLinkInitialized);
    window.addEventListener('load', checkTronLink);
    
    // Set up account change listener
    const accountChangeHandler = () => {
      checkTronLink();
      if (wasConnected && !isConnected) {
        connect().catch(console.error);
      }
    };
    
    window.addEventListener('accountsChanged', accountChangeHandler);

    // Cleanup
    return () => {
      window.removeEventListener('tronLink#initialized', onTronLinkInitialized);
      window.removeEventListener('load', checkTronLink);
      window.removeEventListener('accountsChanged', accountChangeHandler);
    };
  }, [checkTronLink, connect, isConnected]);

  return {
    isConnected,
    address,
    network,
    isLoading,
    hasTronLink,
    connect,
    disconnect,
    checkTronLink
  };
}
