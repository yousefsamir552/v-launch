import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './context/AppContext';
import { BrandingProvider } from './context/BrandingContext';
import { CustomIconsProvider } from './context/CustomIconsContext';
import { NotificationCenterProvider } from './context/NotificationCenterContext';
import { ChatProvider } from './context/ChatContext';
import { ThemeProvider } from './context/ThemeContext';
import { installGlobalLatinDigitNormalizer } from './utils/latinDigits';
import { registerServiceWorker } from './utils/webPushClient';
import './index.css';

installGlobalLatinDigitNormalizer();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <BrandingProvider>
        <AppProvider>
          <CustomIconsProvider>
            <NotificationCenterProvider>
              <ChatProvider>
                <App />
              </ChatProvider>
            </NotificationCenterProvider>
          </CustomIconsProvider>
        </AppProvider>
      </BrandingProvider>
    </ThemeProvider>
  </React.StrictMode>
);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    registerServiceWorker();
  });
}
