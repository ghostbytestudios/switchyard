import { generateKeyPair } from './index';

const { publicKey, privateKey } = generateKeyPair();
console.log(`# frontend (Netlify) and worker\nKEYVAULT_PUBLIC_KEY=${publicKey}\n`);
console.log(`# worker (Render) only. Never commit this.\nKEYVAULT_PRIVATE_KEY=${privateKey}`);
