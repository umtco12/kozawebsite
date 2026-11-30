import type { ImgHTMLAttributes } from "react";
import { responsiveImageAttributes } from "./responsive-image-model.mjs";

// Kategori ve Son Dakika aynı bölüm manşetini ve kart ızgarasını kullanır.
export const sectionLeadSizes =
  "(max-width: 640px) calc(100vw - 24px), (max-width: 900px) min(680px, calc(100vw - 26px)), (max-width: 1000px) calc(100vw - 40px), min(475px, calc(55.56vw - 237px))";
export const sectionCardSizes =
  "auto, (max-width: 640px) calc(100vw - 24px), (max-width: 1000px) 48vw, 280px";

type ResponsiveImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "srcSet" | "sizes" | "alt"> & {
  src: string;
  alt: string;
  sizes: string;
  preferredWidth?: 480 | 768 | 1024 | 1440;
};

export function ResponsiveImage({ src, alt, sizes, preferredWidth, decoding = "async", ...props }: ResponsiveImageProps) {
  const responsive = responsiveImageAttributes(src, { sizes, preferredWidth });
  // Bu bileşen Next Image yerine projenin kendi boyutlandırılmış WebP hattını kullanır.
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...props} {...responsive} alt={alt} decoding={decoding} />;
}
