import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = { title: 'StackLens', description: 'Maps a business’s tools, processes and automations, then ranks what to automate first.' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased font-sans">{children}</body>
    </html>
  );
}
