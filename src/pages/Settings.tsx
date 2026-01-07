import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useLanguage } from '@/contexts/LanguageContext';
import { Globe, Settings as SettingsIcon } from 'lucide-react';
import { toast } from 'sonner';

export default function Settings() {
  const { language, changeLanguage, t } = useLanguage();

  const handleLanguageChange = (newLanguage: 'es' | 'en') => {
    changeLanguage(newLanguage);
    toast.success(t('settings.changesSaved'), {
      description: t('settings.languageDesc'),
    });
  };

  return (
    <div className="min-h-screen bg-[#0a0e14] py-8">
      <div className="container mx-auto px-4 max-w-4xl">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <SettingsIcon className="h-8 w-8 text-[#00e701]" />
            <h1 className="text-3xl font-bold text-white">{t('settings.title')}</h1>
          </div>
          <p className="text-gray-400">
            {t('settings.languageDesc')}
          </p>
        </div>

        {/* Language Settings Card */}
        <Card className="bg-[#1a1f2e] border-[#2a3142] p-6">
          <div className="space-y-6">
            {/* Language Section */}
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Globe className="h-5 w-5 text-[#00e701]" />
                <div>
                  <h2 className="text-lg font-semibold text-white">
                    {t('settings.language')}
                  </h2>
                  <p className="text-sm text-gray-400">
                    {t('settings.languageDesc')}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="language" className="text-white">
                  {t('settings.language')}
                </Label>
                <Select value={language} onValueChange={handleLanguageChange}>
                  <SelectTrigger
                    id="language"
                    className="bg-[#0a0e14] border-[#2a3142] text-white"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1a1f2e] border-[#2a3142]">
                    <SelectItem value="es" className="text-white hover:bg-[#2a3142]">
                      🇪🇸 {t('settings.spanish')}
                    </SelectItem>
                    <SelectItem value="en" className="text-white hover:bg-[#2a3142]">
                      🇬🇧 {t('settings.english')}
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {/* Current Language Info */}
              <div className="mt-4 p-4 bg-[#0a0e14] rounded-lg border border-[#2a3142]">
                <div className="flex items-center justify-between">
                  <span className="text-sm text-gray-400">
                    {t('common.language')}:
                  </span>
                  <span className="text-sm font-semibold text-[#00e701]">
                    {language === 'es' ? '🇪🇸 Español' : '🇬🇧 English'}
                  </span>
                </div>
              </div>
            </div>

            {/* Info Box */}
            <div className="mt-6 p-4 bg-blue-500/10 border border-blue-500/20 rounded-lg">
              <p className="text-sm text-blue-400">
                💡 {t('settings.languageChangeInfo')}
              </p>
            </div>
          </div>
        </Card>

        {/* Additional Settings Sections (Future) */}
        <div className="mt-6 p-6 bg-[#1a1f2e] border border-[#2a3142] rounded-lg">
          <p className="text-sm text-gray-400 text-center">
            {t('settings.moreComingSoon')}
          </p>
        </div>
      </div>
    </div>
  );
}