import { useLanguage } from '@/contexts/LanguageContext';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

export default function LanguageSwitcher() {
  const { language, changeLanguage } = useLanguage();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="hover:bg-[#1a1f2e] w-10 h-10">
          <span className="text-2xl leading-none" role="img" aria-label="Current Language">
            {language === 'es' ? '🇪🇸' : '🇺🇸'}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="bg-[#1a1f2e] border-[#2a3142]">
        <DropdownMenuItem 
          onClick={() => changeLanguage('es')}
          className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer gap-2"
        >
          <span className="text-xl">🇪🇸</span>
          <span>Español</span>
        </DropdownMenuItem>
        <DropdownMenuItem 
          onClick={() => changeLanguage('en')}
          className="text-gray-300 hover:text-white hover:bg-[#2a3142] cursor-pointer gap-2"
        >
          <span className="text-xl">🇺🇸</span>
          <span>English</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
