import { useState, useEffect } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Separator } from '@/components/ui/separator';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Bell, Check, CheckCheck, Trash2, X } from 'lucide-react';
import {
  listenToNotifications,
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
  getNotificationIcon,
  getNotificationColor,
  formatRelativeTime,
  Notification,
} from '@/lib/notifications-service';
import { useLanguage } from '@/contexts/LanguageContext';

export default function NotificationsPanel() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { t } = useLanguage();
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);

  // Escuchar notificaciones en tiempo real
  useEffect(() => {
    if (!user) {
      setNotifications([]);
      return;
    }

    const unsubscribe = listenToNotifications(user.uid, (newNotifications) => {
      setNotifications(newNotifications);
    });

    return () => unsubscribe();
  }, [user]);

  // Contar notificaciones no leídas
  const unreadCount = notifications.filter(n => !n.read).length;

  // Manejar click en notificación
  const handleNotificationClick = async (notification: Notification) => {
    // Marcar como leída
    if (!notification.read) {
      await markNotificationAsRead(notification.id);
    }

    // Navegar a la página de historial o detalles
    setOpen(false);
    navigate(`/history`);
  };

  // Marcar todas como leídas
  const handleMarkAllAsRead = async () => {
    await markAllNotificationsAsRead(notifications);
  };

  // Eliminar notificación
  const handleDeleteNotification = async (e: React.MouseEvent, notificationId: string) => {
    e.stopPropagation();
    await deleteNotification(notificationId);
  };

  if (!user) return null;

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative hover:bg-white/10 transition-colors duration-200"
        >
          <Bell className="h-5 w-5 text-gray-300" />
          {unreadCount > 0 && (
            <Badge
              className="absolute -top-1 -right-1 h-5 w-5 flex items-center justify-center p-0 bg-red-500 text-white text-xs"
            >
              {unreadCount > 9 ? '9+' : unreadCount}
            </Badge>
          )}
        </Button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="end"
        className="w-96 glass-panel p-0 text-gray-100"
      >
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-white/10 bg-black/20">
          <div className="flex items-center gap-2">
            <Bell className="h-4 w-4 text-[#00e701]" />
            <h3 className="font-semibold text-white">{t('notifications.title')}</h3>
            {unreadCount > 0 && (
              <Badge variant="secondary" className="bg-red-500 text-white">
                {unreadCount}
              </Badge>
            )}
          </div>
          {unreadCount > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleMarkAllAsRead}
              className="text-xs text-gray-400 hover:text-white hover:bg-[#2a3142]"
            >
              <CheckCheck className="h-3 w-3 mr-1" />
              {t('notifications.markAll')}
            </Button>
          )}
        </div>

        {/* Lista de notificaciones */}
        <ScrollArea className="h-[400px]">
          {notifications.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 px-4">
              <Bell className="h-12 w-12 text-gray-600 mb-3" />
              <p className="text-sm text-gray-400 text-center">
                {t('notifications.empty')}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#2a3142]">
              {notifications.map((notification) => (
                <div
                  key={notification.id}
                  onClick={() => handleNotificationClick(notification)}
                  className={`p-2 cursor-pointer transition-colors hover:bg-[#0f1419] ${
                    !notification.read ? 'bg-[#0f1419]/50' : ''
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {/* Icono */}
                    <div className="text-lg flex-shrink-0">
                      {getNotificationIcon(notification.type)}
                    </div>

                    {/* Contenido Compacto */}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h4
                          className={`text-xs font-bold ${
                            !notification.read ? 'text-white' : 'text-gray-400'
                          }`}
                        >
                          {notification.title}
                        </h4>
                        <span className="text-[10px] text-gray-500 whitespace-nowrap">
                          {formatRelativeTime(notification.createdAt)}
                        </span>
                      </div>

                      <p className="text-[11px] text-gray-400 leading-tight mt-0.5 line-clamp-2">
                        {notification.message}
                      </p>
                    </div>
                    
                    {/* Botón Borrar (Pequeño) */}
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={(e) => handleDeleteNotification(e, notification.id)}
                      className="h-5 w-5 p-0 hover:bg-[#2a3142] text-gray-600 hover:text-red-500"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        {/* Footer */}
        {notifications.length > 0 && (
          <>
            <Separator className="bg-[#2a3142]" />
            <div className="p-3 text-center">
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setOpen(false);
                  navigate('/history');
                }}
                className="text-xs text-[#00e701] hover:text-[#00c001] hover:bg-[#1a1f2e]"
              >
                {t('notifications.viewAll')}
              </Button>
            </div>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
