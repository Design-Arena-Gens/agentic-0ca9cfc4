import './globals.css';

export const metadata = {
  title: 'AI Music Generator',
  description: 'Generate original melodies and drums with Magenta',
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
      </body>
    </html>
  );
}
