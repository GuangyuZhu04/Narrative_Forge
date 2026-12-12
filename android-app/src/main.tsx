import './mobile/nativeStorage'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import './mobile.css'
import './module-mobile.css'
import './mobile-study.css'
import App from './App.tsx'
import { WallpaperProvider } from './features/wallpaper/WallpaperProvider.tsx'
import { TypographyProvider } from './features/typography/TypographyProvider.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <TypographyProvider>
      <WallpaperProvider>
        <App />
      </WallpaperProvider>
    </TypographyProvider>
  </StrictMode>,
)
