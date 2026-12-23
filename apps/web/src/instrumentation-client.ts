// The browser can offer installation before the lazy welcome wizard hydrates.
interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

declare global {
  interface Window {
    amateInstallPrompt?: InstallPrompt;
    amateInstalled?: boolean;
  }
}

window.addEventListener('beforeinstallprompt', event => {
  if (location.pathname !== '/app') return;
  if (document.querySelector('.companion-welcome')) event.preventDefault();
  window.amateInstallPrompt = event as InstallPrompt;
});

window.addEventListener('appinstalled', () => {
  delete window.amateInstallPrompt;
  window.amateInstalled = true;
});

export {};
