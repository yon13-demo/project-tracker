import type { Metadata } from 'next';
import { Urbanist } from 'next/font/google';
import './proyek.css';

// Self-hosted at build time by next/font (no request to Google from the browser).
const urbanist = Urbanist({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--ph-font', display: 'swap' });

export const metadata: Metadata = {
  title: 'Project Hours · Weave',
  description: 'Jam, progress dan alarm per project dari Project Hour Tracker.',
};

export default function ProyekLayout({ children }: { children: React.ReactNode }) {
  return <div className={`ph ${urbanist.variable}`}>{children}</div>;
}
