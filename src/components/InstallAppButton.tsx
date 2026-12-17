import { useState } from 'react';
import {
  homeScreenDirectionMessage,
  installPromptSnoozed,
  installSnoozeUntil,
  usePWAInstall,
  type InstallPlatform,
} from '../lib/pwa';
import { toast } from '../lib/toast';
import { Icon } from './Icon';

type Variant = 'topbar' | 'login';
const SNOOZE_KEY = 'cf_install_prompt_snooze_until';

async function triggerDirectInstall(
  platform: InstallPlatform,
  canNativeInstall: boolean,
  installNative: () => Promise<'accepted' | 'dismissed' | 'unavailable'>,
): Promise<void> {
  if (canNativeInstall) {
    const outcome = await installNative();
    if (outcome === 'accepted') {
      toast('Aplicativo CongelaFit adicionado à Tela de Início!');
    }
    return;
  }

  if (platform === 'ios' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    toast(homeScreenDirectionMessage('ios', true));
    try {
      await navigator.share({
        title: 'CongelaFit Premium',
        url: window.location.href,
      });
      return;
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
    }
  }

  toast(homeScreenDirectionMessage(platform, false));
}

export function InstallAppButton({ variant = 'topbar' }: { variant?: Variant }) {
  const { platform, isInstalled, canNativeInstall, installNative } = usePWAInstall();

  if (isInstalled) return null;

  const onTrigger = () => void triggerDirectInstall(platform, canNativeInstall, installNative);

  if (variant === 'topbar') {
    return (
      <button
        type="button"
        className="icon-btn install-icon-btn"
        onClick={onTrigger}
        aria-label="Instalar aplicativo"
        title="Instalar aplicativo"
      >
        <Icon name="download" size={19} />
        <span className="install-topbar-lbl">Instalar app</span>
      </button>
    );
  }

  return (
    <button type="button" className="install-banner" onClick={onTrigger}>
      <Icon name="download" size={16} />
      <span>Instalar aplicativo</span>
    </button>
  );
}

/**
 * Aviso automático de instalação (Android/iOS/Desktop). Aparece só onde o Layout o coloca (a Home)
 * e, ao ser fechado, fica quieto por 14 dias: antes voltava a cada visita e cobria o conteúdo em todas as telas.
 */
export function InstallAutoPrompt() {
  const { platform, isInstalled, canNativeInstall, installNative } = usePWAInstall();
  const [dismissed, setDismissed] = useState(() => {
    try {
      return installPromptSnoozed(localStorage.getItem(SNOOZE_KEY), Date.now());
    } catch {
      return false;
    }
  });

  const shouldShow = !isInstalled && !dismissed && (canNativeInstall || platform !== 'desktop');

  if (!shouldShow) return null;

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(SNOOZE_KEY, String(installSnoozeUntil(Date.now())));
    } catch {
      /* noop */
    }
  };

  return (
    <aside className="install-auto-bar noprint" aria-label="Instalar aplicativo">
      <img src={`${import.meta.env.BASE_URL}icons/icon-192.png`} alt="" width={38} height={38} />
      <div className="install-auto-txt">
        <b>CongelaFit Premium</b>
        <span>Adicionar à Tela de Início</span>
      </div>
      <button
        type="button"
        className="btn sm"
        onClick={() => void triggerDirectInstall(platform, canNativeInstall, installNative)}
      >
        <Icon name="download" size={15} /> Instalar
      </button>
      <button type="button" className="icon-btn sm" onClick={dismiss} aria-label="Fechar aviso de instalação">
        <Icon name="close" size={16} />
      </button>
    </aside>
  );
}
