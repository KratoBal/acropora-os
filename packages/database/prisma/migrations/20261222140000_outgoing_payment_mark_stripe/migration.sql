-- A WEBSHOP KÁRTYÁS (STRIPE) FIZETÉSÉNEK FORRÁSA (E8, acrobot 77664): a kártyás számla fizetetlenként megy ki, és a
-- Stripe-elszámolás feloldott fizetés-sora jelöli kifizetettre. A sourceRef a Stripe tranzakció azonosítója. Csak egy új
-- enum-érték, adat nem változik.
ALTER TYPE "OutgoingPaymentMarkSource" ADD VALUE 'STRIPE';
