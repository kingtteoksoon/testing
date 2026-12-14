import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = { title: "ECP | 협업 플랫폼", description: "기업·팀 통합 협업 플랫폼" };
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ko"><body>{children}</body></html>;
}
