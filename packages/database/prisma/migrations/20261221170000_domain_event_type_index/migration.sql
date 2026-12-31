-- The own-sale events by type and time (card 25155727, OS #3619): the Medusa projection reads
-- `product.variant.sale.set` / `.cleared` events in a 7-day window every round. The existing
-- (aggregateType, aggregateId, occurredAt) index helps that query only by its first column.
CREATE INDEX "DomainEvent_eventType_occurredAt_idx" ON "DomainEvent"("eventType", "occurredAt");
