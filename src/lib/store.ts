import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { SportEvent } from '@/lib/mock-data';

// Types
export type Outcome = 'home' | 'draw' | 'away';
export type BettingMode = 'real' | 'virtual';

interface BetSlipState {
  visible: boolean;
  selectedEvent: SportEvent | null;
  selectedOutcome: Outcome | null;
  customOdds: number;
  open: (event: SportEvent, outcome: Outcome) => void;
  close: () => void;
  setSelectedEvent: (event: SportEvent | null) => void;
  setSelectedOutcome: (outcome: Outcome | null) => void;
  setCustomOdds: (odds: number) => void;
  clearBetSlip: () => void;
}

interface WalletState {
  balance: number;
  virtualBalance: number;
  mode: BettingMode;
  modalOpen: boolean;
  setBalance: (balance: number) => void;
  setVirtualBalance: (balance: number) => void;
  toggleMode: () => void;
  getActiveBalance: () => number;
  setActiveBalance: (balance: number) => void;
  openModal: () => void;
  closeModal: () => void;
}

interface FilterState {
  selectedLeague: string;
  searchQuery: string;
  setSelectedLeague: (league: string) => void;
  setSearchQuery: (query: string) => void;
}

// BetSlip Store
export const useBetSlip = create<BetSlipState>((set) => ({
  visible: false,
  selectedEvent: null,
  selectedOutcome: null,
  customOdds: 2.0,
  open: (event, outcome) => {
    const baseOdds = event.baseOdds[outcome] || 2.0;
    set({
      visible: true,
      selectedEvent: event,
      selectedOutcome: outcome,
      customOdds: baseOdds,
    });
  },
  close: () => set({ visible: false, selectedEvent: null, selectedOutcome: null }),
  setSelectedEvent: (event) => set({ selectedEvent: event }),
  setSelectedOutcome: (outcome) => set({ selectedOutcome: outcome }),
  setCustomOdds: (odds) => set({ customOdds: odds }),
  clearBetSlip: () =>
    set({
      visible: false,
      selectedEvent: null,
      selectedOutcome: null,
      customOdds: 2.0,
    }),
}));

// Wallet Store with dual balance (real and virtual)
export const useWallet = create<WalletState>()(
  persist(
    (set, get) => ({
      balance: 0, // USDT real
      virtualBalance: 1000, // vUSDT virtual (inicial)
      mode: 'virtual', // Modo por defecto: virtual para que usuarios prueben primero
      modalOpen: false,
      
      setBalance: (balance) => set({ balance }),
      
      setVirtualBalance: (virtualBalance) => set({ virtualBalance }),
      
      toggleMode: () => set((state) => ({
        mode: state.mode === 'real' ? 'virtual' : 'real'
      })),
      
      getActiveBalance: () => {
        const state = get();
        return state.mode === 'real' ? state.balance : state.virtualBalance;
      },
      
      setActiveBalance: (balance) => {
        const state = get();
        if (state.mode === 'real') {
          set({ balance });
        } else {
          set({ virtualBalance: balance });
        }
      },

      openModal: () => set({ modalOpen: true }),
      closeModal: () => set({ modalOpen: false }),
    }),
    {
      name: 'wallet-storage',
    }
  )
);

// Filter Store
export const useFilter = create<FilterState>((set) => ({
  selectedLeague: 'all',
  searchQuery: '',
  setSelectedLeague: (league) => set({ selectedLeague: league }),
  setSearchQuery: (query) => set({ searchQuery: query }),
}));