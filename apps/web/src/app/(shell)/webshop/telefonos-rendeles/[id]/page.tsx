import { PhoneCartPage } from "@/components/webshop-orders/phone-cart-page";

export default async function TelephoneOrderCartPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <PhoneCartPage id={id} />;
}
