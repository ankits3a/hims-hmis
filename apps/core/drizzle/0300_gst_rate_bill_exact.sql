-- #1053 a supplier invoice typed with GST in the rate drafts a supplier bill equal to the invoice, to the paisa.
-- grn_lines.line_value_paise (nullable, additive): a paid line's value before GST exactly as the supplier's invoice
-- states it (packs x rate less the discount, a rate with GST divided by 1 + the rate once for the line, half up). The
-- bill is drafted and matched on it; unit_cost_paise stays the floored per-unit cost the stock is valued at. Its CHECK
-- holds it between qty_base x unit cost and that plus a paisa a unit and a paisa a pack (the two floors).
-- supplier_bill_lines_money_ck is RELAXED, not dropped: the value before GST must be within HALF A PAISA A PACK of
-- qty_packs x rate_paise (was: equal), and never negative. 20 strips at Rs 14.00 with 5% GST in it are Rs 266.67 before
-- GST; no whole-paisa rate says that (Rs 13.33 x 20 = Rs 266.60), so the nearest rate is kept beside the stated value.
-- Every existing row has taxable = qty x rate, so every one passes the new check.
ALTER TABLE "supplier_bill_lines" DROP CONSTRAINT "supplier_bill_lines_money_ck";--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "line_value_paise" bigint;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_line_value_ck" CHECK ("grn_lines"."line_value_paise" is null or (not "grn_lines"."free_goods"
      and "grn_lines"."line_value_paise" between "grn_lines"."qty_base" * "grn_lines"."unit_cost_paise" and "grn_lines"."qty_base" * ("grn_lines"."unit_cost_paise" + 1) + "grn_lines"."qty_in_uom"));--> statement-breakpoint
ALTER TABLE "supplier_bill_lines" ADD CONSTRAINT "supplier_bill_lines_money_ck" CHECK ("supplier_bill_lines"."rate_paise" >= 0 and "supplier_bill_lines"."gst_rate_bps" >= 0 and "supplier_bill_lines"."taxable_paise" >= 0 and 2 * abs("supplier_bill_lines"."taxable_paise" - "supplier_bill_lines"."qty_packs" * "supplier_bill_lines"."rate_paise") <= "supplier_bill_lines"."qty_packs");