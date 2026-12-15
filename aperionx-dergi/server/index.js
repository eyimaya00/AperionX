import { createApp } from './app.js';
import { PORT } from './config.js';
import { setupCode } from './auth.js';

createApp().listen(PORT, () => {
  console.log(`APERIONX dergi: http://localhost:${PORT}`);
  if (setupCode) {
    console.log(`İlk yönetici hesabı için: http://localhost:${PORT}/yonetim`);
    console.log(`Kurulum kodu: ${setupCode}`);
  }
});
