import { useAuth } from '@/contexts/AuthContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { useWallet } from '@/lib/store';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { LogOut, User, History as HistoryIcon, ListChecks, Settings as SettingsIcon, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { useState } from 'react';
import AuthModal from './AuthModal';
import NotificationsPanel from './NotificationsPanel';
import BalanceToggle from './BalanceToggle';
import LanguageSwitcher from './LanguageSwitcher';
import { Link, useNavigate } from 'react-router-dom';

export default function Header() {
  const { user, signOut } = useAuth();
  const { t } = useLanguage();
  const { openModal } = useWallet();
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const navigate = useNavigate();

  const handleSignOut = async () => {
    try {
      await signOut();
      toast.success(t('auth.logoutSuccess'));
      navigate('/');
    } catch (error) {
      toast.error(t('auth.loginError'));
    }
  };

  return (
    <>
      <header className="sticky top-0 z-40 w-full border-b bg-[#0f1419] border-[#2a3142]">
        <div className="container flex h-16 items-center justify-between">
          {/* Logo */}
          <Link to="/" className="flex items-center">
            <span className="font-bold text-2xl bg-gradient-to-r from-[#00e701] to-[#00a001] bg-clip-text text-transparent">
              FairMatch
            </span>
          </Link>

          {/* Centro - Botón Mis Apuestas (solo visible si está autenticado) */}
          <div className="flex-1 flex justify-center">
            {user && (
              <Button
                onClick={() => navigate('/my-bets')}
                variant="ghost"
                className="text-white hover:text-[#00e701] hover:bg-[#1a1f2e] font-semibold"
              >
                <ListChecks className="mr-2 h-5 w-5" />
                {t('navbar.myBets')}
              </Button>
            )}
          </div>

          {/* User Section */}
          <div className="flex items-center gap-4">
            <LanguageSwitcher />
            
            {user ? (
              <>
                {/* Balance Toggle */}
                <BalanceToggle />

                {/* Wallet Button */}
                <Button 
                  variant="ghost" 
                  size="icon" 
                  onClick={openModal} 
                  className="h-12 w-12 text-white hover:text-[#00e701] hover:bg-[#1a1f2e]"
                  title={t('wallet.title') || 'Wallet'}
                >
                  <Wallet className="h-9 w-9" />
                </Button>

                {/* Notifications Panel */}
                <NotificationsPanel />

                {/* User Menu */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" className="relative h-10 w-10 rounded-full hover:bg-[#1a1f2e]">
                      <Avatar className="h-10 w-10">
                        <AvatarImage src={user.photoURL || undefined} alt={user.displayName || 'User'} />
                        <AvatarFallback className="bg-[#00e701] text-black font-bold">
                          {user.displayName?.[0] || user.email?.[0].toUpperCase()}
                        </AvatarFallback>
                      </Avatar>
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-56 bg-[#1a1f2e] border-[#2a3142]" align="end" forceMount>
                    <DropdownMenuLabel className="font-normal">
                      <div className="flex flex-col space-y-1">
                        <p className="text-sm font-medium leading-none text-white">{user.displayName || t('common.profile')}</p>
                        <p className="text-xs leading-none text-gray-400">{user.email}</p>
                      </div>
                    </DropdownMenuLabel>
                    <DropdownMenuSeparator className="bg-[#2a3142]" />
                    <DropdownMenuItem 
                      onClick={() => navigate('/profile')}
                      className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer"
                    >
                      <User className="mr-2 h-4 w-4" />
                      <span>{t('common.profile')}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem 
                      onClick={() => navigate('/history')}
                      className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer"
                    >
                      <HistoryIcon className="mr-2 h-4 w-4" />
                      <span>{t('wallet.transactions')}</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem 
                      onClick={() => navigate('/settings')}
                      className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer"
                    >
                      <SettingsIcon className="mr-2 h-4 w-4" />
                      <span>{t('common.settings')}</span>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator className="bg-[#2a3142]" />
                    <DropdownMenuItem 
                      onClick={handleSignOut}
                      className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer"
                    >
                      <LogOut className="mr-2 h-4 w-4" />
                      <span>{t('common.logout')}</span>
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : (
              <Button 
                onClick={() => setAuthModalOpen(true)}
                className="bg-[#00e701] hover:bg-[#00c001] text-black font-bold"
              >
                {t('common.login')}
              </Button>
            )}
          </div>
        </div>
      </header>

      {/* Auth Modal */}
      <AuthModal open={authModalOpen} onOpenChange={setAuthModalOpen} />
    </>
  );
}