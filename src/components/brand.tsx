import Image from "next/image";
import { Workflow } from "lucide-react";
import { imagePath } from "@/lib/identity-images";
import { publicIdentity } from "@/lib/platform-identity";

export async function Brand({ dark = false }: { dark?: boolean }) {
  const { name, images } = await publicIdentity();
  const logo = dark ? images.alternate ?? images.logo : images.logo;
  return <span className="brand">
    {logo ? <Image unoptimized src={imagePath(logo)} width={38} height={38} alt="" style={{objectFit:"contain",height:38}}/>
      : <span className="brand-icon"><Workflow size={22}/></span>}
    {name}
  </span>;
}
