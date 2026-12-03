import { generateKeyPair } from './index';

// Prints a fresh key pair. Put the public key in the frontend's environment
// and the private key ONLY in the worker's environment.
const { publicKey, privateKey } = generateKeyPair();
console.log(`# frontend (Netlify) and worker\nKEYVAULT_PUBLIC_KEY=${publicKey}\n`);
console.log(`# worker (Render) only. Never commit this.\nKEYVAULT_PRIVATE_KEY=${privateKey}`);
