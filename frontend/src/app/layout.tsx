import type { Metadata, Viewport } from 'next';
import { Geist, Martian_Mono } from 'next/font/google';
import '@xyflow/react/dist/base.css';
import './globals.css';

const geist = Geist({ subsets: ['latin'], variable: '--font-geist' });
const martian = Martian_Mono({ subsets: ['latin'], variable: '--font-martian' });

export const metadata: Metadata = {
  title: { default: 'Switchyard', template: '%s · Switchyard' },
  description: 'Build, run and watch multi-agent workflows.',
};

export const viewport: Viewport = { colorScheme: 'dark', themeColor: '#12151c' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${geist.variable} ${martian.variable}`}>
      <body>{children}</body>
    </html>
  );
}
