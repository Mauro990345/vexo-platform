import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { buildWazeUrl } from "@/lib/clinic-location";

export const dynamic = "force-dynamic";

// Link curto do Waze da clínica (a partir das coordenadas salvas), plano B
// em texto do cartão de endereço no Instagram. Mesmo padrão de /c/[id].
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const appUrl = process.env.APP_URL ?? "";
  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    select: { googleMapsLat: true, googleMapsLng: true },
  });
  if (clinic?.googleMapsLat == null || clinic.googleMapsLng == null) {
    return NextResponse.redirect(`${appUrl}/login`, 302);
  }
  return NextResponse.redirect(buildWazeUrl({ lat: clinic.googleMapsLat, lng: clinic.googleMapsLng }), 302);
}
