import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Flaky Tracker",
  description: "Flaky test tracking and quarantine",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
