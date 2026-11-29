import type { Metadata } from "next";
import { publicIdentity } from "@/lib/platform-identity";
import { imagePath } from "@/lib/identity-images";
import localFont from "next/font/local";
import "./globals.css";

const geistSans = localFont({
  src: "./fonts/Geist-Variable.woff2",
  variable: "--font-geist-sans",
  weight: "100 900",
});

const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  weight: "100 900",
});

export async function generateMetadata(): Promise<Metadata> {
  const {name, title, description, social_title, social_description, images} = await publicIdentity();
  const share = {
    title: social_title || title,
    description: social_description || description,
    images: images.sharing ? [imagePath(images.sharing)] : undefined,
  };
  return {
    metadataBase: new URL(process.env.BETTER_AUTH_URL!),
    title, description, applicationName: name,
    icons: {
      icon: images.favicon ? imagePath(images.favicon) : "/favicon.ico",
      apple: images.app ? imagePath(images.app) : undefined,
    },
    openGraph: {siteName: name, ...share},
    twitter: {card: images.sharing ? "summary_large_image" : "summary", ...share},
  };
}

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">{children}</body>
    </html>
  );
}
