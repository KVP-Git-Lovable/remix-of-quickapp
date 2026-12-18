-- Staging sync, part 4: settings and scheduled jobs
-- Generated from a structure comparison of the Remix of QuickApp database and the staging database (17 December 2026).
-- Adds what staging has and replaces changed functions and rules. No table, column with data, or record is removed. Safe to run again.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL check_function_bodies = off;
SET LOCAL search_path = public, extensions;
SET LOCAL client_min_messages = warning;
DO $$
BEGIN
  IF to_regclass('public.tally_agents') IS NULL OR to_regclass('public.retailers') IS NULL THEN
    RAISE EXCEPTION 'This update belongs to the Remix of QuickApp database (the one with the Tally connector). Nothing was changed.';
  END IF;
  IF to_regclass('public.v_loyalty_status') IS NULL THEN
    RAISE EXCEPTION 'Run the earlier parts of the staging sync first. Nothing was changed.';
  END IF;
END $$;


-- ----------------------------------------------------------------------
-- Choice lists the new screens read
-- ----------------------------------------------------------------------
INSERT INTO public.reportable_datasets (key, label, source, measures, is_active, dimensions, description, supports_matrix)
SELECT r.key, r.label, r.source, r.measures, r.is_active, r.dimensions, r.description, r.supports_matrix
FROM jsonb_populate_recordset(NULL::public.reportable_datasets, $json$[ { "key": "attendance", "label": "Attendance", "source": "get_attendance_report", "measures": [ { "agg": "sum", "key": "total_hours", "label": "Total hours", "format": "number" },
  { "agg": "count", "key": "present", "label": "Present", "format": "number" },
  { "agg": "count", "key": "absent", "label": "Absent", "format": "number" },
  { "agg": "count", "key": "half_day", "label": "Half day", "format": "number" },
  { "agg": "count", "key": "on_leave", "label": "Leave", "format": "number" },
  { "agg": "sum", "key": "planned_visits", "label": "Planned visits", "format": "number" } ], "is_active": true, "dimensions": [ { "key": "team_member", "label": "Team member" },
  { "key": "status", "label": "Status" },
  { "key": "beat", "label": "Beat" },
  { "key": "date", "label": "Date" },
  { "key": "check_in_time", "label": "Check-in time" },
  { "key": "check_out_time", "label": "Check-out time" },
  { "key": "planned_visits", "label": "Planned visits" },
  { "key": "planned_visit_avg", "label": "Planned visit average (30d)" },
  { "key": "beat_avg_order_value", "label": "Beat average order value" },
  { "key": "total_hours", "label": "Total hours" } ], "description": "Daily attendance records with status and hours per team member.", "supports_matrix": true },
  { "key": "field_activity", "label": "Field activity", "source": "get_field_activity_report", "measures": [ { "agg": "sum", "key": "hours", "label": "Hours", "format": "number" },
  { "agg": "sum", "key": "visits", "label": "Visits", "format": "number" },
  { "agg": "sum", "key": "productive", "label": "Productive visits", "format": "number" },
  { "agg": "sum", "key": "unproductive", "label": "Unproductive visits", "format": "number" },
  { "agg": "sum", "key": "pending", "label": "Pending visits", "format": "number" },
  { "agg": "sum", "key": "active_beats", "label": "Active beats", "format": "number" },
  { "agg": "sum", "key": "orders", "label": "Orders", "format": "number" },
  { "agg": "sum", "key": "quantity", "label": "Quantity", "format": "number" },
  { "agg": "sum", "key": "revenue", "label": "Revenue (₹)", "format": "currency" } ], "is_active": true, "dimensions": [ { "key": "team_member", "label": "Team member" },
  { "key": "last_order", "label": "Last order" } ], "description": "Per-person activity: hours present, visits and outcomes, beats covered, last order, and what they billed. Includes people who sold nothing.", "supports_matrix": false },
  { "key": "gamification", "label": "Gamification", "source": "get_gamification_report", "measures": [ { "agg": "sum", "key": "points", "unit": "pts", "label": "Points earned", "format": "number" },
  { "agg": "sum", "key": "awards", "label": "Times awarded", "format": "number" },
  { "agg": "sum", "key": "share_pct", "unit": "%", "label": "Share of points", "format": "number" },
  { "agg": "sum", "key": "points_active", "unit": "pts", "label": "Still unspent", "format": "number" },
  { "agg": "sum", "key": "points_redeemed", "unit": "pts", "label": "Already spent", "format": "number" },
  { "agg": "sum", "key": "points_expired", "unit": "pts", "label": "Expired", "format": "number" },
  { "agg": "avg", "key": "points_per_award", "unit": "pts", "label": "Points per award", "format": "number", "summable": false },
  { "agg": "avg", "key": "balance", "unit": "pts", "label": "Balance now", "format": "number", "summable": false },
  { "agg": "avg", "key": "redemptions", "label": "Redemptions", "format": "number", "summable": false },
  { "agg": "avg", "key": "voucher_value", "label": "Voucher value", "format": "currency", "summable": false },
  { "agg": "avg", "key": "rank", "label": "Rank", "format": "number", "summable": false } ], "is_active": true, "dimensions": [ { "key": "team_member", "label": "Team member" },
  { "key": "role", "label": "Role" },
  { "key": "game", "label": "Game" },
  { "key": "action", "label": "Action" },
  { "key": "award_date", "label": "Date" },
  { "key": "week", "label": "Week" },
  { "key": "month", "label": "Month" } ], "description": "Points earned by game and by person, with what is still unspent", "supports_matrix": true },
  { "key": "orders", "label": "Orders", "source": "get_orders_report", "measures": [ { "agg": "count", "key": "order_count", "label": "Order count", "format": "number" },
  { "agg": "sum", "key": "total_amount", "label": "Total amount", "format": "currency" },
  { "agg": "sum", "key": "subtotal", "label": "Subtotal", "format": "currency" },
  { "agg": "sum", "key": "discount_amount", "label": "Discount", "format": "currency" } ], "is_active": true, "dimensions": [ { "key": "order_date", "label": "Order date" },
  { "key": "order_number", "label": "Order #" },
  { "key": "team_member", "label": "Team member" },
  { "key": "retailer", "label": "Retailer" },
  { "key": "beat", "label": "Beat" },
  { "key": "status", "label": "Status" },
  { "key": "payment_status", "label": "Payment status" },
  { "key": "delivery_status", "label": "Delivery status" },
  { "key": "distributor", "label": "Distributor" } ], "description": "Orders placed with amount and status per team member / distributor.", "supports_matrix": true },
  { "key": "sales", "label": "Secondary sales", "source": "get_sales_report", "measures": [ { "agg": "sum", "key": "orders", "label": "Orders", "format": "number" },
  { "agg": "sum", "key": "quantity", "unit": "KG", "label": "Quantity", "format": "number" },
  { "agg": "sum", "key": "revenue", "label": "Revenue (₹)", "format": "currency" },
  { "agg": "avg", "key": "rate", "label": "Rate", "format": "currency" },
  { "agg": "count", "key": "new_retailers", "label": "New retailers", "format": "number" },
  { "agg": "sum", "key": "productive", "label": "Productive visits", "format": "number" },
  { "agg": "sum", "key": "unproductive", "label": "Unproductive visits", "format": "number" },
  { "agg": "sum", "key": "pending", "label": "Pending visits", "format": "number" },
  { "agg": "sum", "key": "planned_visits", "label": "Planned visits", "format": "number" },
  { "agg": "avg", "key": "beat_avg_order_value", "label": "Beat average order value", "format": "currency" },
  { "agg": "avg", "key": "productivity_pct", "label": "Productivity %", "format": "number" },
  { "agg": "sum", "key": "not_visited", "label": "Not visited", "format": "number" },
  { "agg": "avg", "key": "drop_size", "label": "Drop size (₹/order)", "format": "currency" },
  { "agg": "avg", "key": "revenue_share", "label": "Revenue contribution %", "format": "number" },
  { "agg": "avg", "key": "aov_vs_beat_pct", "tone": "vs100", "label": "Order value vs beat avg %", "format": "percent" } ], "is_active": true, "dimensions": [ { "key": "order_date", "label": "Date" },
  { "key": "team_member", "label": "Team member" },
  { "key": "beat", "label": "Beat" },
  { "key": "retailer", "label": "Retailer" },
  { "key": "distributor", "label": "Distributor" },
  { "key": "product", "label": "Product" },
  { "key": "category", "label": "Category" },
  { "key": "uom", "label": "UOM" },
  { "key": "status", "label": "Status" } ], "description": "Secondary orders — quantity (kg/units) and revenue (₹) per team member, retailer, distributor, product.", "supports_matrix": true },
  { "key": "visits", "label": "Visits", "source": "get_visits_report", "measures": [ { "agg": "count", "key": "visit_count", "label": "Visit count", "format": "number" },
  { "agg": "count", "key": "productive_visits", "label": "Productive visits", "format": "number" } ], "is_active": true, "dimensions": [ { "key": "visit_date", "label": "Visit date" },
  { "key": "team_member", "label": "Team member" },
  { "key": "beat", "label": "Beat" },
  { "key": "retailer", "label": "Retailer" },
  { "key": "status", "label": "Status" },
  { "key": "check_in_time", "label": "Check-in time" },
  { "key": "check_out_time", "label": "Check-out time" } ], "description": "Retailer visits with check-in / check-out state per team member.", "supports_matrix": true } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.reportable_datasets x WHERE x.key = r.key);
INSERT INTO public.feedback_module_config (icon, bands, color, label, module, scored, decimals, is_active, is_builtin, sort_order, description, display_scale, show_on_visit)
SELECT r.icon, r.bands, r.color, r.label, r.module, r.scored, r.decimals, r.is_active, r.is_builtin, r.sort_order, r.description, r.display_scale, r.show_on_visit
FROM jsonb_populate_recordset(NULL::public.feedback_module_config, $json$[ { "icon": "Paintbrush", "bands": [], "color": "orange", "label": "Branding Request", "module": "branding_request", "scored": false, "decimals": 1, "is_active": true, "is_builtin": true, "sort_order": 20, "description": "Raise a branding or asset request", "display_scale": 10, "show_on_visit": true },
  { "icon": "Truck", "bands": [], "color": "amber", "label": "Distributor Visit", "module": "distributor_visit", "scored": true, "decimals": 1, "is_active": true, "is_builtin": false, "sort_order": 40, "description": "Captured by the coordinator on a distributor visit.", "display_scale": 10, "show_on_visit": true },
  { "icon": "Users", "bands": [ { "min": 8, "color": "green", "label": "Excellent" },
  { "min": 6, "color": "yellow", "label": "Good" },
  { "min": 4, "color": "orange", "label": "Fair" },
  { "min": 0, "color": "red", "label": "Needs work" } ], "color": "purple", "label": "Joint Visit", "module": "joint_sales", "scored": true, "decimals": 1, "is_active": true, "is_builtin": true, "sort_order": 30, "description": "Feedback from a joint visit", "display_scale": 10, "show_on_visit": true },
  { "icon": "MessageSquare", "bands": [], "color": "blue", "label": "Order", "module": "order", "scored": false, "decimals": 1, "is_active": false, "is_builtin": true, "sort_order": 100, "description": null, "display_scale": 10, "show_on_visit": false },
  { "icon": "MessageSquare", "bands": [ { "min": 8, "color": "green", "label": "Excellent" },
  { "min": 6, "color": "yellow", "label": "Good" },
  { "min": 4, "color": "orange", "label": "Fair" },
  { "min": 0, "color": "red", "label": "Needs work" } ], "color": "blue", "label": "Retailer Feedback", "module": "retailer_feedback", "scored": true, "decimals": 1, "is_active": true, "is_builtin": true, "sort_order": 10, "description": "Share feedback about the retailer", "display_scale": 10, "show_on_visit": true },
  { "icon": "MessageSquare", "bands": [], "color": "blue", "label": "Visit", "module": "visit", "scored": false, "decimals": 1, "is_active": false, "is_builtin": true, "sort_order": 100, "description": null, "display_scale": 10, "show_on_visit": false } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.feedback_module_config x WHERE x.module = r.module);
INSERT INTO public.feedback_questions (id, module, scored, weight, options, section, field_key, help_text, is_active, scale_max, applies_to, sort_order, is_required, retailer_ids, question_text, question_type)
SELECT r.id, r.module, r.scored, r.weight, r.options, r.section, r.field_key, r.help_text, r.is_active, r.scale_max, r.applies_to, r.sort_order, r.is_required, r.retailer_ids, r.question_text, r.question_type
FROM jsonb_populate_recordset(NULL::public.feedback_questions, $json$[ { "id": "ada7c594-d423-4bbe-b3c7-227129f785dc", "module": "branding_request", "scored": false, "weight": 1, "options": [ { "label": "Name board", "value": "Name board", "points": 0 },
  { "label": "Paint side walls", "value": "Paint side walls", "points": 0 },
  { "label": "Instore marketing board", "value": "Instore marketing board", "points": 0 },
  { "label": "Free samples", "value": "Free samples", "points": 0 },
  { "label": "Shelf branding", "value": "Shelf branding", "points": 0 },
  { "label": "Window graphics", "value": "Window graphics", "points": 0 },
  { "label": "Floor graphics", "value": "Floor graphics", "points": 0 },
  { "label": "Banner stands", "value": "Banner stands", "points": 0 },
  { "label": "Posters", "value": "Posters", "points": 0 },
  { "label": "Other", "value": "Other", "points": 0 } ], "section": "Form Options", "field_key": "asset_type", "help_text": "Choices offered when adding a branding asset", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 10, "is_required": true, "retailer_ids": null, "question_text": "Asset Type", "question_type": "multi_choice" },
  { "id": "70d59d15-d6c1-49e4-8a56-b4387eecde99", "module": "branding_request", "scored": false, "weight": 1, "options": [ { "label": "High", "value": "High", "points": 0 },
  { "label": "Medium", "value": "Medium", "points": 0 },
  { "label": "Low", "value": "Low", "points": 0 },
  { "label": "Not Sure", "value": "Not Sure", "points": 0 } ], "section": "Form Options", "field_key": "impact_to_business", "help_text": "How much the retailer expects this to lift business", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 20, "is_required": false, "retailer_ids": null, "question_text": "Expected Impact", "question_type": "multi_choice" },
  { "id": "6af156b5-3a8a-4d36-85f1-7baaa68245d7", "module": "branding_request", "scored": false, "weight": 1, "options": [ { "label": "Request received", "value": "Request received", "points": 0 },
  { "label": "Approved", "value": "Approved", "points": 0 },
  { "label": "In progress", "value": "In progress", "points": 0 },
  { "label": "Delayed", "value": "Delayed", "points": 0 },
  { "label": "Work completed", "value": "Work completed", "points": 0 },
  { "label": "Implemented", "value": "Implemented", "points": 0 },
  { "label": "Rejected", "value": "Rejected", "points": 0 } ], "section": "Workflow", "field_key": "status", "help_text": "The stages a branding request moves through", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 30, "is_required": false, "retailer_ids": null, "question_text": "Request Status", "question_type": "multi_choice" },
  { "id": "721ab68f-f452-4c1b-b620-12f6e9e8192e", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Stock & Inventory", "field_key": "stock_availability", "help_text": "Is he carrying the agreed norm across the range?", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 10, "is_required": true, "retailer_ids": null, "question_text": "Stock availability against norm", "question_type": "rating" },
  { "id": "586435da-d310-4414-84d3-3197eaca2dc1", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Stock & Inventory", "field_key": "stock_freshness", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 20, "is_required": false, "retailer_ids": null, "question_text": "Stock freshness and near-expiry control", "question_type": "rating" },
  { "id": "edb484f2-4625-4c00-ba62-cb20404775e9", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Stock & Inventory", "field_key": "warehouse_condition", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 30, "is_required": false, "retailer_ids": null, "question_text": "Warehouse and storage condition", "question_type": "rating" },
  { "id": "951a6bdd-0b7b-46a9-a753-6484b089df55", "module": "distributor_visit", "scored": false, "weight": 1, "options": null, "section": "Stock & Inventory", "field_key": "stock_gaps", "help_text": "Count of lines showing nil stock.", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 40, "is_required": false, "retailer_ids": null, "question_text": "SKUs out of stock today", "question_type": "number" },
  { "id": "c2464ae7-7cc3-4026-b02c-0e58c3e1adbd", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Market & Sales", "field_key": "secondary_push", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 50, "is_required": true, "retailer_ids": null, "question_text": "Secondary sales push to retailers", "question_type": "rating" },
  { "id": "467b9bf5-1b86-48db-8952-43cf861863b2", "module": "distributor_visit", "scored": true, "weight": 1, "options": [ { "label": "Fully aware and passing on", "value": "full", "points": 5 },
  { "label": "Aware but not passing on", "value": "partial", "points": 3 },
  { "label": "Unaware of current schemes", "value": "none", "points": 1 } ], "section": "Market & Sales", "field_key": "scheme_awareness", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 60, "is_required": false, "retailer_ids": null, "question_text": "Awareness of the current schemes", "question_type": "multi_choice" },
  { "id": "da6cf6f7-800b-4e1f-ab11-6c40bd00901c", "module": "distributor_visit", "scored": true, "weight": 1, "options": [ { "label": "No notable activity", "value": "none", "points": 5 },
  { "label": "Some pressure on price", "value": "price", "points": 3 },
  { "label": "Aggressive scheme or new launch", "value": "aggressive", "points": 1 } ], "section": "Market & Sales", "field_key": "competition_activity", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 70, "is_required": false, "retailer_ids": null, "question_text": "Competition activity in the territory", "question_type": "multi_choice" },
  { "id": "ea9e45b6-4ced-4685-b0b8-3c313476e085", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Service & Compliance", "field_key": "order_discipline", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 80, "is_required": false, "retailer_ids": null, "question_text": "Order cycle and indent discipline", "question_type": "rating" },
  { "id": "44aa27c6-f7f5-418f-8cea-a1bfc8b953c9", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Service & Compliance", "field_key": "payment_discipline", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 90, "is_required": true, "retailer_ids": null, "question_text": "Payment discipline", "question_type": "rating" },
  { "id": "73b2e86c-59c8-4374-907d-a5a2dca14104", "module": "distributor_visit", "scored": true, "weight": 1, "options": [ { "label": "No", "value": "no", "points": 5 },
  { "label": "Yes", "value": "yes", "points": 1 } ], "section": "Service & Compliance", "field_key": "claims_pending", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 100, "is_required": false, "retailer_ids": null, "question_text": "Claims or settlements pending", "question_type": "yes_no" },
  { "id": "aa958087-8499-4900-a964-9c0006390cdd", "module": "distributor_visit", "scored": true, "weight": 1, "options": null, "section": "Infrastructure", "field_key": "manpower_adequacy", "help_text": null, "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 110, "is_required": false, "retailer_ids": null, "question_text": "Salesman and delivery manpower adequacy", "question_type": "rating" },
  { "id": "77de1f71-7fda-4aaf-8e30-58d8d5084988", "module": "distributor_visit", "scored": true, "weight": 1, "options": [ { "label": "Adequate", "value": "adequate", "points": 5 },
  { "label": "Stretched", "value": "stretched", "points": 3 },
  { "label": "Short", "value": "short", "points": 1 } ], "section": "Infrastructure", "field_key": "vehicle_availability", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 120, "is_required": false, "retailer_ids": null, "question_text": "Delivery vehicle availability", "question_type": "multi_choice" },
  { "id": "626becd1-d629-4e8f-824b-399c102800a4", "module": "distributor_visit", "scored": false, "weight": 1, "options": null, "section": "Visit Notes", "field_key": "discussion_highlights", "help_text": "The substance of the conversation, in your own words.", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 130, "is_required": true, "retailer_ids": null, "question_text": "What was discussed", "question_type": "text" },
  { "id": "3ad3fd5b-0cd5-44b2-a500-f620ffb48e18", "module": "distributor_visit", "scored": false, "weight": 1, "options": null, "section": "Visit Notes", "field_key": "action_items", "help_text": "What he committed to, and by when.", "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 140, "is_required": false, "retailer_ids": null, "question_text": "Action items agreed", "question_type": "text" },
  { "id": "8728059a-d9c6-427b-8242-3436528346fc", "module": "distributor_visit", "scored": false, "weight": 1, "options": null, "section": "Visit Notes", "field_key": "next_visit_focus", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 150, "is_required": false, "retailer_ids": null, "question_text": "Focus for the next visit", "question_type": "text" },
  { "id": "c0a3f1cb-f4df-4553-abf6-39d2d4be95a6", "module": "joint_sales", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_packaging_feedback", "help_text": "Packaging quality & appeal", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 10, "is_required": false, "retailer_ids": null, "question_text": "Product Packaging", "question_type": "rating" },
  { "id": "e7654d5d-3b2c-4f64-83e9-42a38a5a99f0", "module": "joint_sales", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_sku_range_feedback", "help_text": "Variety of products stocked", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 20, "is_required": false, "retailer_ids": null, "question_text": "Product SKU Range", "question_type": "rating" },
  { "id": "b68249ad-3f03-466c-aef4-b2bf71b9cffe", "module": "joint_sales", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_quality_feedback", "help_text": "Customer satisfaction with quality", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 30, "is_required": false, "retailer_ids": null, "question_text": "Product Quality", "question_type": "rating" },
  { "id": "5330f302-234c-4c91-bbf2-a4a6574d9285", "module": "joint_sales", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "service_feedback", "help_text": "Service experience", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 40, "is_required": false, "retailer_ids": null, "question_text": "Service Quality", "question_type": "rating" },
  { "id": "9adf1f2a-7cec-4679-bee1-bbefa5181c28", "module": "joint_sales", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "consumer_feedback", "help_text": "End consumer feedback", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 50, "is_required": false, "retailer_ids": null, "question_text": "Consumer Satisfaction", "question_type": "rating" },
  { "id": "c54ec6fd-3fd9-4b12-8691-d20387f72de3", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Excellent - Prime shelf space", "value": "Excellent - Prime shelf space", "points": 5 },
  { "label": "Good - Visible location", "value": "Good - Visible location", "points": 4 },
  { "label": "Average - Needs improvement", "value": "Average - Needs improvement", "points": 2 },
  { "label": "Poor - Not visible", "value": "Poor - Not visible", "points": 1 } ], "section": "Market Assessment", "field_key": "placement_feedback", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 60, "is_required": false, "retailer_ids": null, "question_text": "Product Placement", "question_type": "multi_choice" },
  { "id": "4df1a87d-e59d-4ef3-a34c-36e93ae28f01", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Actively promotes us over competition", "value": "Actively promotes us over competition", "points": 5 },
  { "label": "Promotes equally with competition", "value": "Promotes equally with competition", "points": 4 },
  { "label": "Prefers competition slightly", "value": "Prefers competition slightly", "points": 2 },
  { "label": "Heavily promotes competition", "value": "Heavily promotes competition", "points": 1 } ], "section": "Market Assessment", "field_key": "promotion_vs_competition", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 70, "is_required": false, "retailer_ids": null, "question_text": "Promotes Us vs Competition", "question_type": "multi_choice" },
  { "id": "592436c1-c476-4125-a665-1d6394828f53", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Clearly understands and promotes USP", "value": "Clearly understands and promotes USP", "points": 5 },
  { "label": "Aware of key USPs", "value": "Aware of key USPs", "points": 4 },
  { "label": "Limited awareness", "value": "Limited awareness", "points": 2 },
  { "label": "No awareness of USP", "value": "No awareness of USP", "points": 1 } ], "section": "Market Assessment", "field_key": "product_usp_feedback", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 80, "is_required": false, "retailer_ids": null, "question_text": "Product USP Awareness", "question_type": "multi_choice" },
  { "id": "ebf0c002-ffdd-414c-b691-387ac33fe03f", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Highly effective - Driving sales", "value": "Highly effective - Driving sales", "points": 5 },
  { "label": "Moderately effective", "value": "Moderately effective", "points": 4 },
  { "label": "Not very effective", "value": "Not very effective", "points": 2 },
  { "label": "Needs better schemes", "value": "Needs better schemes", "points": 1 } ], "section": "Market Assessment", "field_key": "schemes_feedback", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 90, "is_required": false, "retailer_ids": null, "question_text": "Schemes Effectiveness", "question_type": "multi_choice" },
  { "id": "66e8d51d-89e6-47b7-906a-4fee1e6a6fd5", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Very competitive", "value": "Very competitive", "points": 5 },
  { "label": "Competitive", "value": "Competitive", "points": 4 },
  { "label": "Slightly higher than competitors", "value": "Slightly higher than competitors", "points": 2 },
  { "label": "Too expensive", "value": "Too expensive", "points": 1 } ], "section": "Market Assessment", "field_key": "pricing_feedback", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 100, "is_required": false, "retailer_ids": null, "question_text": "Pricing Competitiveness", "question_type": "multi_choice" },
  { "id": "b9d866c1-0fcd-46db-9a9a-8df6c0431318", "module": "joint_sales", "scored": true, "weight": 1, "options": [ { "label": "Highly willing - Ready to expand", "value": "Highly willing - Ready to expand", "points": 5 },
  { "label": "Willing - Open to new products", "value": "Willing - Open to new products", "points": 4 },
  { "label": "Hesitant - Needs convincing", "value": "Hesitant - Needs convincing", "points": 2 },
  { "label": "Not willing - Satisfied with current", "value": "Not willing - Satisfied with current", "points": 1 } ], "section": "Market Assessment", "field_key": "willingness_to_grow_range", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 110, "is_required": false, "retailer_ids": null, "question_text": "Willingness to Grow Range", "question_type": "multi_choice" },
  { "id": "4c915b49-9575-4bba-ab29-40a7b67baaf8", "module": "joint_sales", "scored": false, "weight": 1, "options": null, "section": "Outcome", "field_key": "order_increase_amount", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 120, "is_required": false, "retailer_ids": null, "question_text": "Order Increase (INR)", "question_type": "number" },
  { "id": "7ab0b693-0b1f-46bb-938f-d67f72020faf", "module": "joint_sales", "scored": false, "weight": 1, "options": null, "section": "Notes", "field_key": "conversation_highlights", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 130, "is_required": false, "retailer_ids": null, "question_text": "Conversation Highlights", "question_type": "text" },
  { "id": "1dbceeff-234f-4d23-bd40-f2c17addf8b9", "module": "joint_sales", "scored": false, "weight": 1, "options": null, "section": "Notes", "field_key": "action_items", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 140, "is_required": false, "retailer_ids": null, "question_text": "Action Items", "question_type": "text" },
  { "id": "491b919f-b908-4164-b28e-bdd60198a95e", "module": "joint_sales", "scored": false, "weight": 1, "options": null, "section": "Notes", "field_key": "additional_notes", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 150, "is_required": false, "retailer_ids": null, "question_text": "Additional Notes", "question_type": "text" },
  { "id": "2f84fdbc-b15e-4f5b-93db-7550e5d8dd1f", "module": "retailer_feedback", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_packaging", "help_text": "Packaging quality & appeal", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 10, "is_required": false, "retailer_ids": null, "question_text": "Product Packaging", "question_type": "rating" },
  { "id": "d2a660bc-68e0-49ad-b3d6-2ec6477d899c", "module": "retailer_feedback", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_sku_range", "help_text": "Variety of products stocked", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 20, "is_required": false, "retailer_ids": null, "question_text": "Product SKU Range", "question_type": "rating" },
  { "id": "12f89c99-e791-4ef7-a4ae-a84d8fb73142", "module": "retailer_feedback", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_quality", "help_text": "Customer satisfaction with quality", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 30, "is_required": false, "retailer_ids": null, "question_text": "Product Quality", "question_type": "rating" },
  { "id": "3c4c9a92-58cc-451f-b8d5-1e5d97ea4e98", "module": "retailer_feedback", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "product_placement", "help_text": "Visibility and shelf positioning", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 40, "is_required": false, "retailer_ids": null, "question_text": "Product Placement", "question_type": "rating" },
  { "id": "d9b56d28-623f-46db-a12e-521f42ad41c2", "module": "retailer_feedback", "scored": true, "weight": 1, "options": null, "section": "Performance Ratings", "field_key": "consumer_satisfaction", "help_text": "End consumer feedback", "is_active": true, "scale_max": 5, "applies_to": "all", "sort_order": 50, "is_required": false, "retailer_ids": null, "question_text": "Consumer Satisfaction", "question_type": "rating" },
  { "id": "22b02cc4-43cd-41c3-87fc-96d851786f48", "module": "retailer_feedback", "scored": false, "weight": 1, "options": null, "section": "Notes", "field_key": "summary_notes", "help_text": null, "is_active": true, "scale_max": null, "applies_to": "all", "sort_order": 60, "is_required": false, "retailer_ids": null, "question_text": "Summary Notes", "question_type": "text" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.feedback_questions x WHERE x.id = r.id);
INSERT INTO public.inventory_movement_types (code, label, effect, family, is_active, sort_order, description, affects_balance)
SELECT r.code, r.label, r.effect, r.family, r.is_active, r.sort_order, r.description, r.affects_balance
FROM jsonb_populate_recordset(NULL::public.inventory_movement_types, $json$[ { "code": "OPENING_STOCK", "label": "Opening stock", "effect": "in", "family": "opening", "is_active": true, "sort_order": 10, "description": "Stock on hand when the books were opened", "affects_balance": true },
  { "code": "GRN", "label": "Goods received", "effect": "in", "family": "purchase", "is_active": true, "sort_order": 20, "description": "Received against a purchase or primary order", "affects_balance": true },
  { "code": "INWARD", "label": "Received", "effect": "in", "family": "purchase", "is_active": true, "sort_order": 21, "description": "Received into the warehouse", "affects_balance": true },
  { "code": "TRANSFER_IN", "label": "Transfer in", "effect": "in", "family": "transfer", "is_active": true, "sort_order": 30, "description": "Arrived from another warehouse", "affects_balance": true },
  { "code": "ADJUST_INCREASE", "label": "Adjustment (increase)", "effect": "in", "family": "adjustment", "is_active": true, "sort_order": 40, "description": "Found on a count or added by an approved adjustment", "affects_balance": true },
  { "code": "VAN_SETTLE", "label": "Returned from van", "effect": "in", "family": "van", "is_active": true, "sort_order": 50, "description": "Unsold stock brought back at day end", "affects_balance": true },
  { "code": "SALES_RETURN", "label": "Sales return", "effect": "in", "family": "sales", "is_active": true, "sort_order": 55, "description": "Returned by a retailer", "affects_balance": true },
  { "code": "DISPATCH", "label": "Dispatched", "effect": "out", "family": "sales", "is_active": true, "sort_order": 110, "description": "Issued against an order", "affects_balance": true },
  { "code": "TRANSFER_OUT", "label": "Transfer out", "effect": "out", "family": "transfer", "is_active": true, "sort_order": 120, "description": "Sent to another warehouse", "affects_balance": true },
  { "code": "ADJUST_DECREASE", "label": "Adjustment (decrease)", "effect": "out", "family": "adjustment", "is_active": true, "sort_order": 130, "description": "Written off by an approved adjustment", "affects_balance": true },
  { "code": "VAN_LOADOUT", "label": "Issued to van", "effect": "out", "family": "van", "is_active": true, "sort_order": 140, "description": "Loaded onto a van for the day", "affects_balance": true },
  { "code": "PRIMARY_ORDER", "label": "Primary order", "effect": "out", "family": "purchase", "is_active": true, "sort_order": 150, "description": "Raised against the principal", "affects_balance": true },
  { "code": "PURCHASE_RETURN", "label": "Purchase return", "effect": "out", "family": "purchase", "is_active": true, "sort_order": 155, "description": "Sent back to the principal", "affects_balance": true },
  { "code": "MARK_DAMAGED", "label": "Marked damaged", "effect": "internal", "family": "state", "is_active": true, "sort_order": 210, "description": "Still on the floor, no longer sellable", "affects_balance": false },
  { "code": "MARK_EXPIRED", "label": "Marked expired", "effect": "internal", "family": "state", "is_active": true, "sort_order": 220, "description": "Still on the floor, past its date", "affects_balance": false },
  { "code": "RESERVE", "label": "Reserved", "effect": "internal", "family": "state", "is_active": true, "sort_order": 230, "description": "Committed to an order, not yet issued", "affects_balance": false },
  { "code": "RELEASE", "label": "Released", "effect": "internal", "family": "state", "is_active": true, "sort_order": 240, "description": "Commitment lifted, sellable again", "affects_balance": false },
  { "code": "UOM_CORRECTION", "label": "Unit corrected", "effect": "internal", "family": "correction", "is_active": true, "sort_order": 250, "description": "The unit it was recorded in was fixed, not the quantity", "affects_balance": true },
  { "code": "PRODUCT_MERGE", "label": "Product merged", "effect": "internal", "family": "correction", "is_active": true, "sort_order": 260, "description": "Moved when two product records were merged", "affects_balance": true },
  { "code": "RECONCILIATION", "label": "Reconciliation", "effect": "internal", "family": "correction", "is_active": true, "sort_order": 270, "description": "Balance brought back in line with a recount", "affects_balance": true },
  { "code": "UNKNOWN", "label": "Unclassified", "effect": "internal", "family": "other", "is_active": true, "sort_order": 900, "description": "No movement type was recorded against this entry", "affects_balance": true } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.inventory_movement_types x WHERE x.code = r.code);
INSERT INTO public.stock_adjustment_reasons (id, code, label, direction, is_active, sort_order, stock_bucket, requires_remarks, requires_evidence)
SELECT r.id, r.code, r.label, r.direction, r.is_active, r.sort_order, r.stock_bucket, r.requires_remarks, r.requires_evidence
FROM jsonb_populate_recordset(NULL::public.stock_adjustment_reasons, $json$[ { "id": "44290fe1-4612-4d95-b7f9-3a19e57dce17", "code": "damaged", "label": "Damaged Stock", "direction": "decrease", "is_active": true, "sort_order": 10, "stock_bucket": "damaged", "requires_remarks": true, "requires_evidence": true },
  { "id": "2f91685d-ab20-4103-8bd5-b93c769fa70a", "code": "expired", "label": "Expired Stock", "direction": "decrease", "is_active": true, "sort_order": 20, "stock_bucket": "expired", "requires_remarks": true, "requires_evidence": true },
  { "id": "a14a2976-9385-4c5a-89a3-c0223f136a54", "code": "physical_count", "label": "Physical Stock Correction", "direction": "both", "is_active": true, "sort_order": 30, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "7ff57ea9-fa05-40ea-9e67-8cfeee7673bc", "code": "shortage", "label": "Stock Shortage", "direction": "decrease", "is_active": true, "sort_order": 40, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "e933628c-078d-4d56-bddc-eb7905766a4c", "code": "theft", "label": "Theft / Loss", "direction": "decrease", "is_active": true, "sort_order": 50, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": true },
  { "id": "a608351b-a62f-457f-892a-e1381571d02a", "code": "sample", "label": "Free Samples", "direction": "decrease", "is_active": true, "sort_order": 60, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "02060811-740c-48df-87a6-918878c1f436", "code": "internal_use", "label": "Internal Consumption", "direction": "decrease", "is_active": true, "sort_order": 70, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "d43fbd82-766a-40e8-8288-340ce67a0f73", "code": "found", "label": "Excess / Found Stock", "direction": "increase", "is_active": true, "sort_order": 80, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "cc56a7bd-f080-4e7e-b0b3-779a93b3e17f", "code": "opening", "label": "Opening Stock Correction", "direction": "both", "is_active": true, "sort_order": 90, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false },
  { "id": "281e4798-68df-494a-ab9e-d0da87dfec40", "code": "other", "label": "Other", "direction": "both", "is_active": true, "sort_order": 100, "stock_bucket": "none", "requires_remarks": true, "requires_evidence": false } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.stock_adjustment_reasons x WHERE x.code = r.code);
INSERT INTO public.uom_category_display (category, decimals, display_code)
SELECT r.category, r.decimals, r.display_code
FROM jsonb_populate_recordset(NULL::public.uom_category_display, $json$[ { "category": "Weight", "decimals": 3, "display_code": "KG" },
  { "category": "Volume", "decimals": 3, "display_code": "LITRE" },
  { "category": "Length", "decimals": 2, "display_code": "M" },
  { "category": "Quantity", "decimals": 0, "display_code": "PIECE" },
  { "category": "Packaging", "decimals": 0, "display_code": "ROLL" },
  { "category": "Medication", "decimals": 0, "display_code": "BOTTLE" },
  { "category": "Electronics", "decimals": 0, "display_code": "PIECE_E" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.uom_category_display x WHERE x.category = r.category);
INSERT INTO public.distributor_types (id, code, name, level, sort_order, description, legacy_mapping, parent_allowed, parent_type_code)
SELECT r.id, r.code, r.name, r.level, r.sort_order, r.description, r.legacy_mapping, r.parent_allowed, r.parent_type_code
FROM jsonb_populate_recordset(NULL::public.distributor_types, $json$[ { "id": "b39a37ef-12dd-4024-bd0e-88362cf7ba20", "code": "OEM", "name": "OEM", "level": 1, "sort_order": 0, "description": null, "legacy_mapping": "company", "parent_allowed": false, "parent_type_code": null },
  { "id": "15c8e23c-c7d2-4973-bd09-27c2d381d298", "code": "AG", "name": "Agents", "level": 1, "sort_order": 9, "description": null, "legacy_mapping": "agent", "parent_allowed": false, "parent_type_code": null },
  { "id": "bac7cd51-d09f-4dc0-9977-be05766e7d80", "code": "DD", "name": "Direct Distributor", "level": 2, "sort_order": 1, "description": null, "legacy_mapping": "direct_distributor", "parent_allowed": true, "parent_type_code": "OEM" },
  { "id": "c293f18d-ff09-488e-b39b-bcbdded9b3ef", "code": "SS", "name": "Super Stockist", "level": 2, "sort_order": 2, "description": null, "legacy_mapping": "super_stockist", "parent_allowed": true, "parent_type_code": "OEM" },
  { "id": "67e89d5f-43fa-4fc7-8212-ef9e70c8d2d8", "code": "USS", "name": "Under Super Stockist", "level": 3, "sort_order": 3, "description": null, "legacy_mapping": "under_super_stockist", "parent_allowed": true, "parent_type_code": "SS" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.distributor_types x WHERE x.code = r.code);
INSERT INTO public.gamification_trigger_catalog (label, subject, category, is_wired, fires_from, description, trigger_type, display_order)
SELECT r.label, r.subject, r.category, r.is_wired, r.fires_from, r.description, r.trigger_type, r.display_order
FROM jsonb_populate_recordset(NULL::public.gamification_trigger_catalog, $json$[ { "label": "Order placed", "subject": "user", "category": "orders", "is_wired": false, "fires_from": null, "description": "Awards when a rep places an order.", "trigger_type": "order_placed", "display_order": 10 },
  { "label": "Order confirmed", "subject": "user", "category": "orders", "is_wired": false, "fires_from": null, "description": "Awards when an order is confirmed.", "trigger_type": "order_confirmed", "display_order": 20 },
  { "label": "Consecutive orders", "subject": "user", "category": "orders", "is_wired": false, "fires_from": null, "description": "Awards on a run of orders from the same retailer.", "trigger_type": "order_frequency", "display_order": 30 },
  { "label": "Visit completed", "subject": "user", "category": "visits", "is_wired": false, "fires_from": null, "description": "Awards on any completed visit.", "trigger_type": "visit_completed", "display_order": 10 },
  { "label": "Productive visit (visit with order)", "subject": "user", "category": "visits", "is_wired": false, "fires_from": null, "description": "Awards on a visit that carried an order.", "trigger_type": "productive_visit", "display_order": 20 },
  { "label": "Visit count reached", "subject": "user", "category": "visits", "is_wired": true, "fires_from": "Trigger on the visits table", "description": "Daily tiers against the rep's productive visit target.", "trigger_type": "total_visits", "display_order": 30 },
  { "label": "New retailer added", "subject": "user", "category": "retailers", "is_wired": true, "fires_from": "The Add Retailer screen", "description": "Awards when a rep adds a retailer.", "trigger_type": "retailer_created", "display_order": 10 },
  { "label": "Retailer verified", "subject": "user", "category": "retailers", "is_wired": true, "fires_from": "Trigger on the retailers table", "description": "Awards when a retailer is verified.", "trigger_type": "retailer_verified", "display_order": 20 },
  { "label": "First order from a new retailer", "subject": "user", "category": "retailers", "is_wired": false, "fires_from": null, "description": "Awards on a new retailer's first order.", "trigger_type": "first_order_new_retailer", "display_order": 30 },
  { "label": "New retailer activation (order milestones)", "subject": "user", "category": "retailers", "is_wired": false, "fires_from": null, "description": "The milestone ladder on a new retailer's orders.", "trigger_type": "new_retailer_activation", "display_order": 40 },
  { "label": "Retailer stays active (streak)", "subject": "user", "category": "retailers", "is_wired": false, "fires_from": null, "description": "Awards while a retailer keeps ordering.", "trigger_type": "retailer_active_streak", "display_order": 50 },
  { "label": "Day started (check-in)", "subject": "user", "category": "attendance", "is_wired": false, "fires_from": null, "description": "Awards on the day's first check-in.", "trigger_type": "attendance_check_in", "display_order": 10 },
  { "label": "Full day completed", "subject": "user", "category": "attendance", "is_wired": false, "fires_from": null, "description": "Awards on a full day in the market.", "trigger_type": "attendance_full_day", "display_order": 20 },
  { "label": "On-time check-in", "subject": "user", "category": "attendance", "is_wired": false, "fires_from": null, "description": "Awards when the day starts before the cut-off.", "trigger_type": "attendance_on_time", "display_order": 30 },
  { "label": "Attendance streak", "subject": "user", "category": "attendance", "is_wired": false, "fires_from": null, "description": "Awards on consecutive days present.", "trigger_type": "attendance_streak", "display_order": 40 },
  { "label": "Order contains a focused product", "subject": "user", "category": "products", "is_wired": false, "fires_from": null, "description": "Awards when an order carries a product flagged Focused.", "trigger_type": "focused_product_sales", "display_order": 10 },
  { "label": "First focus-product order for a retailer", "subject": "user", "category": "products", "is_wired": false, "fires_from": null, "description": "Awards the first time a retailer takes a focus product.", "trigger_type": "new_product_introduction", "display_order": 20 },
  { "label": "Beat growth achieved", "subject": "user", "category": "beats", "is_wired": false, "fires_from": null, "description": "Awards the beat owner on month-on-month growth.", "trigger_type": "beat_growth", "display_order": 10 },
  { "label": "New retailers added in a beat", "subject": "user", "category": "beats", "is_wired": false, "fires_from": null, "description": "Awards on retailers added inside a beat.", "trigger_type": "beat_new_retailers", "display_order": 20 },
  { "label": "Target achievement (period close)", "subject": "user", "category": "targets", "is_wired": true, "fires_from": "Nightly cron, gam-target-tiers", "description": "Tiers against the rep's own period target.", "trigger_type": "target_achievement", "display_order": 10 },
  { "label": "Competition intelligence submitted", "subject": "user", "category": "captures", "is_wired": false, "fires_from": null, "description": "Awards on a competition capture.", "trigger_type": "competition_insight", "display_order": 10 },
  { "label": "Retailer feedback submitted", "subject": "user", "category": "captures", "is_wired": false, "fires_from": null, "description": "Awards on a retailer feedback capture.", "trigger_type": "retailer_feedback", "display_order": 20 },
  { "label": "Branding request submitted", "subject": "user", "category": "captures", "is_wired": false, "fires_from": null, "description": "Awards on a branding request.", "trigger_type": "branding_request", "display_order": 30 },
  { "label": "Team member hit the daily visit bar", "subject": "manager", "category": "visits", "is_wired": true, "fires_from": "Daily cron, gam-team-ptv-daily", "description": "Pays the MANAGER, once per team member per day, when that member made the day's visit bar at the required productive rate.", "trigger_type": "team_ptv", "display_order": 40 },
  { "label": "Beat grew month on month", "subject": "manager", "category": "beats", "is_wired": true, "fires_from": "Daily cron, gam-team-monthly", "description": "Pays the MANAGER, once per beat per month, for a beat under them that grew and is big enough to count.", "trigger_type": "team_beat_growth", "display_order": 30 },
  { "label": "Second joint visit completed with a rep", "subject": "manager", "category": "visits", "is_wired": true, "fires_from": "Daily cron, gam-team-monthly", "description": "Pays the MANAGER, once per rep per month, for a completed second joint visit with feedback captured.", "trigger_type": "team_joint_sales", "display_order": 50 },
  { "label": "Team member met their target", "subject": "manager", "category": "targets", "is_wired": true, "fires_from": "Daily cron, gam-team-monthly", "description": "Pays the MANAGER, once per team member per month, when that member met their target and enough of the team did too.", "trigger_type": "team_target", "display_order": 20 },
  { "label": "Team member met their points target", "subject": "manager", "category": "targets", "is_wired": true, "fires_from": "Daily cron, gam-team-monthly", "description": "Pays the MANAGER, once per team member per month, when that member reached their monthly points target.", "trigger_type": "team_points", "display_order": 30 } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.gamification_trigger_catalog x WHERE x.trigger_type = r.trigger_type);
INSERT INTO public.gamification_condition_fields (id, help, unit, label, field_key, value_type, trigger_type, display_order)
SELECT r.id, r.help, r.unit, r.label, r.field_key, r.value_type, r.trigger_type, r.display_order
FROM jsonb_populate_recordset(NULL::public.gamification_condition_fields, $json$[ { "id": "1692264a-62d6-4085-9083-dda368dc8ec4", "help": null, "unit": "₹", "label": "Order value", "field_key": "order_value", "value_type": "number", "trigger_type": "order_placed", "display_order": 10 },
  { "id": "f576043a-3276-4d0f-84d1-8f58a1b1c3ef", "help": null, "unit": null, "label": "Number of line items", "field_key": "line_count", "value_type": "number", "trigger_type": "order_placed", "display_order": 20 },
  { "id": "d66d3a5d-a480-4296-bba3-d43c2bc27c1c", "help": null, "unit": null, "label": "Payment mode", "field_key": "payment_mode", "value_type": "text", "trigger_type": "order_placed", "display_order": 30 },
  { "id": "d7c9db8a-64d4-4ec6-8969-c77ef98bbaca", "help": null, "unit": "₹", "label": "Order value", "field_key": "order_value", "value_type": "number", "trigger_type": "order_confirmed", "display_order": 10 },
  { "id": "886fb71d-d57f-4f35-a440-57466cb7f4d6", "help": null, "unit": null, "label": "Number of line items", "field_key": "line_count", "value_type": "number", "trigger_type": "order_confirmed", "display_order": 20 },
  { "id": "5fa7f3b6-a8d9-428f-a089-b1acd93127bd", "help": null, "unit": null, "label": "Consecutive orders", "field_key": "consecutive_orders", "value_type": "number", "trigger_type": "order_frequency", "display_order": 10 },
  { "id": "d067e830-18c5-49c9-a9ff-fd67db0ca0a7", "help": null, "unit": "minutes", "label": "Visit duration", "field_key": "duration_minutes", "value_type": "number", "trigger_type": "visit_completed", "display_order": 10 },
  { "id": "ccffe4df-9bc1-4f3d-8934-571f095c96eb", "help": null, "unit": null, "label": "Photo captured", "field_key": "has_photo", "value_type": "boolean", "trigger_type": "visit_completed", "display_order": 20 },
  { "id": "403d8b78-839b-452d-9eb7-cf4b24b5d819", "help": null, "unit": "₹", "label": "Order value", "field_key": "order_value", "value_type": "number", "trigger_type": "productive_visit", "display_order": 10 },
  { "id": "d4ce191b-f98d-47f6-9737-af50ca9e204f", "help": null, "unit": null, "label": "Visits in the day", "field_key": "visit_count", "value_type": "number", "trigger_type": "total_visits", "display_order": 10 },
  { "id": "8d12d438-b8cf-4afb-902a-f3b44a7a066d", "help": null, "unit": null, "label": "Productive visits in the day", "field_key": "productive_visit_count", "value_type": "number", "trigger_type": "total_visits", "display_order": 20 },
  { "id": "d261c476-eb47-4a86-bf16-3b68a42fe1ff", "help": null, "unit": null, "label": "GPS captured", "field_key": "has_gps", "value_type": "boolean", "trigger_type": "retailer_created", "display_order": 10 },
  { "id": "1f1cd409-8a1b-4936-a8f5-3ffaefb4844d", "help": null, "unit": null, "label": "Verification score", "field_key": "verification_score", "value_type": "number", "trigger_type": "retailer_verified", "display_order": 10 },
  { "id": "b61fe387-d17e-4dbd-bda6-567057b3cebe", "help": null, "unit": "₹", "label": "Order value", "field_key": "order_value", "value_type": "number", "trigger_type": "first_order_new_retailer", "display_order": 10 },
  { "id": "a1d06a53-e388-466a-8cb4-40ce20d3f525", "help": null, "unit": "days", "label": "Days since the retailer was added", "field_key": "retailer_age_days", "value_type": "number", "trigger_type": "new_retailer_activation", "display_order": 10 },
  { "id": "c43de890-f5ee-4c44-8692-78a51e8e15ad", "help": null, "unit": "0-23", "label": "Check-in hour", "field_key": "check_in_hour", "value_type": "number", "trigger_type": "attendance_check_in", "display_order": 10 },
  { "id": "2d29bf37-c8a7-4984-872e-5aef51473c16", "help": null, "unit": "hours", "label": "Hours worked", "field_key": "worked_hours", "value_type": "number", "trigger_type": "attendance_full_day", "display_order": 10 },
  { "id": "34256b19-45f8-45ee-b61e-ea7e2e57b4d3", "help": null, "unit": "0-23", "label": "Check-in hour", "field_key": "check_in_hour", "value_type": "number", "trigger_type": "attendance_on_time", "display_order": 10 },
  { "id": "84d525a5-9bb6-43be-92e2-7eef7e4c84c2", "help": null, "unit": "days", "label": "Consecutive days present", "field_key": "streak_days", "value_type": "number", "trigger_type": "attendance_streak", "display_order": 10 },
  { "id": "438a7137-a831-4632-9968-6eb3fe338266", "help": null, "unit": null, "label": "No leave taken this month", "field_key": "no_leave_this_month", "value_type": "boolean", "trigger_type": "attendance_streak", "display_order": 20 },
  { "id": "65649d87-3dac-4927-add4-434fc98bbb6b", "help": null, "unit": "days", "label": "Leave days taken this month", "field_key": "leave_days_this_month", "value_type": "number", "trigger_type": "attendance_streak", "display_order": 30 },
  { "id": "b585a09b-9aa8-4327-b6ed-6cbc8d9d03cb", "help": null, "unit": null, "label": "Is last working day of the month", "field_key": "is_month_end", "value_type": "boolean", "trigger_type": "attendance_streak", "display_order": 40 },
  { "id": "0650a4ec-4769-4121-b5b6-f2dc9cf9fcbe", "help": null, "unit": null, "label": "Visits the member made that day", "field_key": "visits_made", "value_type": "number", "trigger_type": "team_ptv", "display_order": 10 },
  { "id": "e4537262-3369-4119-a75a-2b294275a164", "help": null, "unit": null, "label": "Productive visits that day", "field_key": "productive", "value_type": "number", "trigger_type": "team_ptv", "display_order": 20 },
  { "id": "119e3531-7185-452b-b4cc-8613a76a5ca4", "help": null, "unit": "%", "label": "Productive rate that day", "field_key": "productive_pct", "value_type": "percent", "trigger_type": "team_ptv", "display_order": 30 },
  { "id": "705ccaf2-5bba-4c50-b75d-a40ef78de590", "help": null, "unit": "%", "label": "Beat growth on last month", "field_key": "growth_pct", "value_type": "percent", "trigger_type": "team_beat_growth", "display_order": 10 },
  { "id": "52632ae7-37ce-4e61-93b7-7eb18cfaf36d", "help": null, "unit": "₹", "label": "Beat revenue this month", "field_key": "beat_revenue", "value_type": "number", "trigger_type": "team_beat_growth", "display_order": 20 },
  { "id": "745ae26c-da2f-4028-9c8a-bbb9de23730c", "help": null, "unit": "₹", "label": "Beat revenue last month", "field_key": "prev_revenue", "value_type": "number", "trigger_type": "team_beat_growth", "display_order": 30 },
  { "id": "fa4c09a8-fadc-4dd6-a5c6-a301bd0eb0eb", "help": null, "unit": null, "label": "Retailers in the beat", "field_key": "beat_retailers", "value_type": "number", "trigger_type": "team_beat_growth", "display_order": 40 },
  { "id": "7bb6d98d-6791-428e-ab18-82efa7d51e29", "help": null, "unit": null, "label": "Beat is big enough to count", "field_key": "min_size_met", "value_type": "boolean", "trigger_type": "team_beat_growth", "display_order": 50 },
  { "id": "8f4b3650-9158-4815-92bc-6045de909419", "help": null, "unit": null, "label": "Joint visits with this rep", "field_key": "joint_visits", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 10 },
  { "id": "b054dba6-e6ab-41ac-858b-ea56fdea226c", "help": null, "unit": null, "label": "Unique retailers covered", "field_key": "unique_retailers", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 20 },
  { "id": "72bdb606-71a3-4cf5-ac20-0444aa11ce82", "help": null, "unit": null, "label": "Feedback and coaching notes complete", "field_key": "feedback_complete", "value_type": "boolean", "trigger_type": "team_joint_sales", "display_order": 30 },
  { "id": "b3147f26-cf1b-4540-af8d-05bfdf012bb6", "help": null, "unit": "%", "label": "Share of the team covered", "field_key": "team_covered_pct", "value_type": "percent", "trigger_type": "team_joint_sales", "display_order": 40 },
  { "id": "6460967f-ad9e-4507-a292-1f39061537fe", "help": null, "unit": "%", "label": "Member's achievement of their target", "field_key": "achievement_pct", "value_type": "percent", "trigger_type": "team_target", "display_order": 10 },
  { "id": "f4aded74-ca9d-42c1-ac2f-2dc50b19623e", "help": null, "unit": null, "label": "Member's target", "field_key": "target_value", "value_type": "number", "trigger_type": "team_target", "display_order": 20 },
  { "id": "dbf4e507-4f6a-4646-9014-40efc9710cc5", "help": null, "unit": null, "label": "Member's actual", "field_key": "actual_value", "value_type": "number", "trigger_type": "team_target", "display_order": 30 },
  { "id": "76808607-ad2e-42aa-a88b-466cc5067c00", "help": null, "unit": "%", "label": "Share of the team that met target", "field_key": "team_met_pct", "value_type": "percent", "trigger_type": "team_target", "display_order": 40 },
  { "id": "7d623960-934d-41d2-9f47-fa963eac315b", "help": null, "unit": "points", "label": "Points the member earned", "field_key": "points_earned", "value_type": "number", "trigger_type": "team_points", "display_order": 10 },
  { "id": "be6753d9-608d-4159-bcaa-271696c3cb75", "help": null, "unit": "points", "label": "Member's points target", "field_key": "points_target", "value_type": "number", "trigger_type": "team_points", "display_order": 20 },
  { "id": "14a6a845-3412-4555-bd8c-b73e99e026bb", "help": null, "unit": null, "label": "Member reached their points target", "field_key": "points_target_met", "value_type": "boolean", "trigger_type": "team_points", "display_order": 30 },
  { "id": "ea6800a3-fb0c-473d-a9c5-a3fe416525ae", "help": null, "unit": "%", "label": "Share of the team that met theirs", "field_key": "team_met_pct", "value_type": "percent", "trigger_type": "team_points", "display_order": 40 },
  { "id": "dc78fa7e-c1f3-4d84-a66f-ba8bad7f5f86", "help": null, "unit": null, "label": "Productive joint visits", "field_key": "productive_joint_visits", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "a45cc42d-a83a-4c50-938b-f822c5bba088", "help": null, "unit": "%", "label": "Share of joint visits that were productive", "field_key": "productive_pct", "value_type": "percent", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "8ba49980-5c03-4027-bcbb-72d41eeb1d2a", "help": null, "unit": "%", "label": "Follow-up action completion", "field_key": "followup_completion_pct", "value_type": "percent", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "2770fd17-bc0e-4648-bf63-6977f71173bd", "help": null, "unit": null, "label": "Action items raised", "field_key": "followup_total", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "e40497e6-9917-4b01-9b03-ea4b67e8d9f0", "help": null, "unit": null, "label": "Action items closed", "field_key": "followup_done", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "6bf80c3e-aac6-47a9-9641-5425ec78a62a", "help": null, "unit": null, "label": "New retailers onboarded on joint visits", "field_key": "new_retailers", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "f4711fde-82b5-46f5-a565-fc58cfe6754f", "help": null, "unit": null, "label": "Different reps covered this month", "field_key": "reps_covered", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "0acb2c31-0b8e-48e0-8b10-ea948d6ca075", "help": null, "unit": null, "label": "Size of the team", "field_key": "team_size", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 },
  { "id": "ce953fcc-1fc8-401f-8134-5a7ade258b25", "help": null, "unit": null, "label": "Feedback forms filled", "field_key": "feedback_rows", "value_type": "number", "trigger_type": "team_joint_sales", "display_order": 100 } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.gamification_condition_fields x WHERE x.trigger_type = r.trigger_type AND x.field_key = r.field_key);
INSERT INTO public.notification_event_types (id, label, is_active, event_code, description)
SELECT r.id, r.label, r.is_active, r.event_code, r.description
FROM jsonb_populate_recordset(NULL::public.notification_event_types, $json$[ { "id": "f94615fa-af32-4a55-a1c0-dc0674755e1f", "label": "Scheme Updated", "is_active": true, "event_code": "SCHEME_UPDATED", "description": "When an existing scheme is modified" },
  { "id": "b4c841ee-ca32-4825-8865-1bf994e65770", "label": "Scheme Expired", "is_active": true, "event_code": "SCHEME_EXPIRED", "description": "When a scheme reaches its end date" },
  { "id": "1295b160-2196-45ca-97dd-6b8897a98583", "label": "Weekly leaderboard", "is_active": true, "event_code": "WEEKLY_LEADERBOARD", "description": "Weekly top-3 podium announcement" },
  { "id": "21905e99-f2ab-4544-9af0-13930b7320fa", "label": "Monthly leaderboard", "is_active": true, "event_code": "MONTHLY_LEADERBOARD", "description": "Monthly top-3 podium announcement" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.notification_event_types x WHERE x.event_code = r.event_code);
INSERT INTO public.quickapp_help_articles (id, steps, title, module, content, keywords, language, priority, is_active)
SELECT r.id, r.steps, r.title, r.module, r.content, r.keywords, r.language, r.priority, r.is_active
FROM jsonb_populate_recordset(NULL::public.quickapp_help_articles, $json$[ { "id": "20f20122-7e7d-46a0-9dcf-22d9ca81da49", "steps": [ "Enable Location (GPS).", "Ensure mobile data is turned on.", "Stand near the registered retailer location.", "Retry attendance.", "If it still fails, submit a Regularization Request." ], "title": "Unable to Mark Attendance", "module": "Attendance", "content": null, "keywords": [ "attendance", "ಹಾಜರಾತಿ", "ಹಾಜರಿ", "gps", "ಜಿಪಿಎಸ್", "location", "ಸ್ಥಳ", "check in", "ಚೆಕ್ ಇನ್" ], "language": "kn", "priority": 10, "is_active": true },
  { "id": "9e4175c8-d486-47f9-93a3-8c7b2a8e6981", "steps": [ "Enable Location (GPS).", "Ensure mobile data is turned on.", "Stand near the registered retailer location.", "Retry attendance.", "If it still fails, submit a Regularization Request." ], "title": "Unable to Mark Attendance", "module": "Attendance", "content": null, "keywords": [ "attendance", "mark attendance", "gps not working", "location", "check in", "cannot check in" ], "language": "en", "priority": 10, "is_active": true },
  { "id": "16ec64c4-2cad-4317-9629-564ba8de7e57", "steps": [ "Go to Retailers screen.", "Tap the Add Retailer button.", "Enter shop name, owner name and phone number.", "Capture the shop photo and current GPS location.", "Save the retailer." ], "title": "How to Create a New Retailer", "module": "Add Retailer", "content": null, "keywords": [ "retailer", "ರಿಟೇಲರ್", "create retailer", "add retailer", "ಅಂಗಡಿ", "new shop", "ಹೊಸ ಅಂಗಡಿ" ], "language": "kn", "priority": 10, "is_active": true },
  { "id": "f257e76c-0e09-490a-823e-2539c82dbd12", "steps": [ "Go to Retailers screen.", "Tap the Add Retailer button.", "Enter shop name, owner name and phone number.", "Capture the shop photo and current GPS location.", "Save the retailer." ], "title": "How to Create a New Retailer", "module": "Add Retailer", "content": null, "keywords": [ "retailer", "add retailer", "create retailer", "new shop", "onboard retailer" ], "language": "en", "priority": 10, "is_active": true },
  { "id": "5ad0e08d-865e-40b1-9f99-c6d8b2aa129b", "steps": [ "Open the retailer profile.", "Tap New Order.", "Add products and quantities.", "Apply any available schemes.", "Review totals and submit the order." ], "title": "How to Place an Order", "module": "Order Entry", "content": null, "keywords": [ "order", "ಆರ್ಡರ್", "place order", "order entry", "ಬಿಲ್", "sale" ], "language": "kn", "priority": 10, "is_active": true },
  { "id": "19055d2d-304b-4ebb-8611-f42e1e5bcc16", "steps": [ "Open the retailer profile.", "Tap New Order.", "Add products and quantities.", "Apply any available schemes.", "Review totals and submit the order." ], "title": "How to Place an Order", "module": "Order Entry", "content": null, "keywords": [ "order", "place order", "order entry", "create order", "new order" ], "language": "en", "priority": 10, "is_active": true },
  { "id": "a0d8904b-7938-4b80-9566-84b5418af7c4", "steps": [ "Go to My Beat screen.", "Pull down to refresh.", "Confirm today is a working day for that beat.", "If the beat is still missing, contact your Supervisor to reassign." ], "title": "Beat Not Showing or Wrong Beat", "module": "Beat", "content": null, "keywords": [ "beat", "ಬೀಟ್", "route", "ಮಾರ್ಗ", "my beat", "today beat" ], "language": "kn", "priority": 5, "is_active": true },
  { "id": "6eec6bcd-f611-4c3a-bf98-e472d8d72e3e", "steps": [ "Go to My Beat screen.", "Pull down to refresh.", "Confirm today is a working day for that beat.", "If the beat is still missing, contact your Supervisor to reassign." ], "title": "Beat Not Showing or Wrong Beat", "module": "Beat", "content": null, "keywords": [ "beat", "my beat", "route", "todays beat", "beat not showing" ], "language": "en", "priority": 5, "is_active": true },
  { "id": "5cd04066-0dec-4477-9f7f-f86f4b5e600a", "steps": [ "Open Attendance screen.", "Tap Regularization Request.", "Select the missed date.", "Enter the reason.", "Submit and wait for manager approval." ], "title": "How to Submit a Regularization Request", "module": "Regularization", "content": null, "keywords": [ "regularization", "ರೆಗ್ಯುಲರೈಸೇಶನ್", "missed attendance", "ಹಾಜರಾತಿ ತಪ್ಪಿದೆ" ], "language": "kn", "priority": 5, "is_active": true },
  { "id": "88293704-9f57-4ac0-ba7b-1aa5f91733f9", "steps": [ "Open Attendance screen.", "Tap Regularization Request.", "Select the missed date.", "Enter the reason.", "Submit and wait for manager approval." ], "title": "How to Submit a Regularization Request", "module": "Regularization", "content": null, "keywords": [ "regularization", "missed attendance", "attendance request", "regularize" ], "language": "en", "priority": 5, "is_active": true },
  { "id": "120a7a42-1ae0-411d-ba14-773bcf69956d", "steps": [ "Check your internet connection.", "Open the app and pull to refresh.", "Go to Settings and tap Sync Now.", "If it still fails, restart the app." ], "title": "Data Not Syncing / Offline Data Stuck", "module": "Sync", "content": null, "keywords": [ "sync", "ಸಿಂಕ್", "offline", "not syncing", "data stuck", "upload" ], "language": "kn", "priority": 5, "is_active": true },
  { "id": "7faa1542-046c-4d48-8eec-0710a22bc41e", "steps": [ "Check your internet connection.", "Open the app and pull to refresh.", "Go to Settings and tap Sync Now.", "If it still fails, restart the app." ], "title": "Data Not Syncing / Offline Data Stuck", "module": "Sync", "content": null, "keywords": [ "sync", "not syncing", "offline", "data not uploading", "upload failed" ], "language": "en", "priority": 5, "is_active": true },
  { "id": "960ba94c-df33-4113-9458-7964d933cf88", "steps": [ "Confirm the correct phone number or email.", "Use Forgot Password to reset if needed.", "Check your internet connection.", "If it still fails, contact your Administrator." ], "title": "Unable to Login", "module": "Login", "content": null, "keywords": [ "login", "ಲಾಗಿನ್", "password", "ಪಾಸ್ವರ್ಡ್", "cannot login", "sign in" ], "language": "kn", "priority": 5, "is_active": true },
  { "id": "0672c2af-ba8b-469b-9d1b-297ce5fa9e30", "steps": [ "Confirm the correct phone number or email.", "Use Forgot Password to reset if needed.", "Check your internet connection.", "If it still fails, contact your Administrator." ], "title": "Unable to Login", "module": "Login", "content": null, "keywords": [ "login", "cannot login", "password reset", "sign in", "unable to login" ], "language": "en", "priority": 5, "is_active": true },
  { "id": "1f9813f1-d5f9-4804-a365-60e7bb10fd47", "steps": [ "Open Expenses screen.", "Tap Add Expense.", "Select the category such as TA or DA.", "Enter the amount and upload the bill photo.", "Submit for approval." ], "title": "How to Submit an Expense", "module": "Expenses", "content": null, "keywords": [ "expense", "ಖರ್ಚು", "ta", "da", "claim", "ಬಿಲ್ ಅಪ್‌ಲೋಡ್" ], "language": "kn", "priority": 3, "is_active": true },
  { "id": "4597875d-7a80-4bea-9bee-41391ca603fe", "steps": [ "Open Expenses screen.", "Tap Add Expense.", "Select the category such as TA or DA.", "Enter the amount and upload the bill photo.", "Submit for approval." ], "title": "How to Submit an Expense", "module": "Expenses", "content": null, "keywords": [ "expense", "submit expense", "ta", "da", "claim", "upload bill" ], "language": "en", "priority": 3, "is_active": true } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.quickapp_help_articles x WHERE x.id = r.id);
-- The steps of the price book checklist that a person ticks off. All start as open.
INSERT INTO public.price_book_setup_tasks (task_key)
SELECT k FROM unnest(ARRAY['before_after','change_routine','mrp_policy','prod_port','rounding_rule','simulator_checked','structure_decided','team_trained','units_trimmed','visibility_decided','who_can_edit']) k
ON CONFLICT (task_key) DO NOTHING;

-- ----------------------------------------------------------------------
-- Loyalty levels
-- ----------------------------------------------------------------------
INSERT INTO public.retailer_loyalty_tiers (id, icon, colour, benefits, is_active, tier_name, max_points, min_points, sort_order, entity_type)
SELECT r.id, r.icon, r.colour, r.benefits, r.is_active, r.tier_name, r.max_points, r.min_points, r.sort_order, r.entity_type
FROM jsonb_populate_recordset(NULL::public.retailer_loyalty_tiers, $json$[ { "id": "05d4a873-900b-4d0f-800c-f4b01add4b93", "icon": "Award", "colour": "#A97142", "benefits": "Starting tier for every distributor.", "is_active": true, "tier_name": "Bronze", "max_points": 2500, "min_points": 0, "sort_order": 1, "entity_type": "distributor" },
  { "id": "4b14922e-4b5e-4fe3-a323-cb2242c089c9", "icon": "Medal", "colour": "#8A94A6", "benefits": "Priority stock allocation.", "is_active": true, "tier_name": "Silver", "max_points": 7500, "min_points": 2500, "sort_order": 2, "entity_type": "distributor" },
  { "id": "d8faad66-ab43-41ca-bbcd-fa35fa825ceb", "icon": "Trophy", "colour": "#D4A017", "benefits": "Improved credit terms and scheme priority.", "is_active": true, "tier_name": "Gold", "max_points": 20000, "min_points": 7500, "sort_order": 3, "entity_type": "distributor" },
  { "id": "caaca03d-3aa1-4750-ab70-e16841d7439f", "icon": "Crown", "colour": "#5B6CA8", "benefits": "Best terms, first allocation, and annual partner recognition.", "is_active": true, "tier_name": "Platinum", "max_points": null, "min_points": 20000, "sort_order": 4, "entity_type": "distributor" },
  { "id": "d2da0a83-d3c9-4c86-bfcd-0bed843269c4", "icon": "Award", "colour": "#A97142", "benefits": "Starting tier. Every retailer begins here.", "is_active": true, "tier_name": "Bronze", "max_points": 100, "min_points": 0, "sort_order": 1, "entity_type": "retailer" },
  { "id": "f0bfd8ff-8903-41e4-824f-a9ab26b22f77", "icon": "Medal", "colour": "#8A94A6", "benefits": "Priority on new product trials.", "is_active": true, "tier_name": "Silver", "max_points": 300, "min_points": 100, "sort_order": 2, "entity_type": "retailer" },
  { "id": "b65abe41-6ef6-4303-ae76-8d4f987b6108", "icon": "Trophy", "colour": "#D4A017", "benefits": "Priority delivery and access to the mid-tier gift catalogue.", "is_active": true, "tier_name": "Gold", "max_points": 1000, "min_points": 300, "sort_order": 3, "entity_type": "retailer" },
  { "id": "98afb733-727f-4d24-9800-5f03e4228955", "icon": "Crown", "colour": "#5B6CA8", "benefits": "Best rates, first access to schemes, and the full gift catalogue.", "is_active": true, "tier_name": "Platinum", "max_points": null, "min_points": 1000, "sort_order": 4, "entity_type": "retailer" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.retailer_loyalty_tiers x WHERE x.entity_type = r.entity_type AND x.tier_name = r.tier_name);
INSERT INTO public.loyalty_tier_config (is_locked, entity_type, points_basis, allow_demotion, value_per_point, evaluation_period, protect_from_reset)
SELECT r.is_locked, r.entity_type, r.points_basis, r.allow_demotion, r.value_per_point, r.evaluation_period, r.protect_from_reset
FROM jsonb_populate_recordset(NULL::public.loyalty_tier_config, $json$[ { "is_locked": true, "entity_type": "retailer", "points_basis": "loyalty_points", "allow_demotion": false, "value_per_point": 100, "evaluation_period": "lifetime", "protect_from_reset": true },
  { "is_locked": true, "entity_type": "distributor", "points_basis": "order_value", "allow_demotion": false, "value_per_point": 100, "evaluation_period": "lifetime", "protect_from_reset": true } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.loyalty_tier_config x WHERE x.entity_type = r.entity_type);

-- ----------------------------------------------------------------------
-- Starting settings
-- ----------------------------------------------------------------------
INSERT INTO public.agentic_marketing_settings (id, ad_spend_cap, audience_cap, send_window_end, cost_per_message, send_window_start)
SELECT r.id, r.ad_spend_cap, r.audience_cap, r.send_window_end, r.cost_per_message, r.send_window_start
FROM jsonb_populate_recordset(NULL::public.agentic_marketing_settings, $json$[ { "id": true, "ad_spend_cap": 1500, "audience_cap": 1000, "send_window_end": 21, "cost_per_message": 0.85, "send_window_start": 9 } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.agentic_marketing_settings x WHERE x.id = r.id);
-- Invoice numbers keep today's form: INV2026-001.
INSERT INTO public.invoice_document_settings (id, setting_key, setting_value)
SELECT r.id, r.setting_key, r.setting_value
FROM jsonb_populate_recordset(NULL::public.invoice_document_settings, $json$[ { "id": "2676b119-6d40-45c3-9321-b8e802d6a4d8", "setting_key": "number_prefix", "setting_value": "INV" },
  { "id": "3e87ec33-9688-4081-bc5e-a2702d50ae24", "setting_key": "number_fy_start_month", "setting_value": "4" },
  { "id": "699c01cb-794b-4783-9d88-62fd9f204857", "setting_key": "number_separator", "setting_value": "-" },
  { "id": "4fe4c097-b254-49d8-a842-bf6803183609", "setting_key": "number_template", "setting_value": "{prefix}{year}-{seq}" },
  { "id": "37673d2d-d802-4e2a-a791-a19de4915637", "setting_key": "number_year_mode", "setting_value": "calendar" },
  { "id": "9bb390ac-ac95-4b35-b544-8270920b709e", "setting_key": "number_series", "setting_value": "" },
  { "id": "6abe28e6-5fd9-491a-8bd6-f03f8f9fa43d", "setting_key": "number_padding", "setting_value": "3" } ]$json$::jsonb) r
WHERE NOT EXISTS (SELECT 1 FROM public.invoice_document_settings x WHERE x.setting_key = r.setting_key);
-- Attendance before an order is already required today. The check-in rule stays off.
INSERT INTO public.process_gates (gate_key, gate_name, description, requirement, blocks_action, enforcement, audience, message, is_active, sort_order) VALUES
  ('attendance_before_order', 'Attendance before placing an order', 'The rep must have marked attendance for today before an order can be placed. Switching this off means orders can be booked with no attendance record and no GPS behind them, which affects beat coverage and attendance reporting.', 'attendance_marked', 'order_create', 'block', 'app', 'You need to mark your attendance before placing orders. Please start your day first.', true, 10),
  ('check_in_before_order', 'Visit check-in before placing an order', 'The rep must have checked in at the retailer before an order can be placed.', 'visit_check_in', 'order_create', 'block', 'app', 'Check in at this retailer before placing the order.', false, 20)
ON CONFLICT (gate_key) DO NOTHING;
-- The lists of the retailer form, as they are in the app today.
INSERT INTO public.retailer_form_config (retail_types, categories, contact_titles, required_fields)
SELECT '["Individual stall","Kirana store","Super market","Grocery Store","Convenience Store","Provision Store","General Store","Bakery","Milk Parlour","Hotel","Restaurants","Catering Services","Business Office","Others"]',
       '["Category A","Category B","Category C"]', '["Shop owner","Support staff","Family member","Others"]', '["phone","gps","retail_type","category","parent_type"]'
WHERE NOT EXISTS (SELECT 1 FROM public.retailer_form_config);
-- Who approves. Without a row the new version finds no approver; today these go to the managers above the person.
INSERT INTO public.approval_config (entity_type, approval_mode, approval_modes, use_full_hierarchy, max_levels) VALUES
  ('credit_note', 'manager', ARRAY['manager'], true, 10),
  ('order_backdate', 'manager', ARRAY['manager'], true, 10),
  ('order_edit', 'manager', ARRAY['manager'], true, 10),
  ('gamification_redemption', 'admin', ARRAY['admin','manager'], false, 1)
ON CONFLICT (entity_type) DO NOTHING;
-- Reward points: active games give points, as today. No notification per award.
INSERT INTO public.gamification_settings (singleton, engine_enabled, notifications_enabled, point_conversion) VALUES (true, true, false, 1)
ON CONFLICT (singleton) DO NOTHING;

-- ----------------------------------------------------------------------
-- Target types: quantity and revenue from the business plans
-- ----------------------------------------------------------------------
-- The new target sync looks for these two names. Weight 0: the weights of the existing types still add up to 100.
INSERT INTO public.target_kpi_definitions (kpi_key, kpi_name, description, data_source, calculation_method, unit, weightage, is_active, display_order) VALUES
  ('quantity', 'Quantity', 'Total order quantity achieved', 'order quantity', 'sum', 'number', 0, true, 10),
  ('revenue', 'Revenue', 'Total order value achieved', 'order value', 'sum', 'currency', 0, true, 11)
ON CONFLICT (kpi_key) DO NOTHING;

-- ----------------------------------------------------------------------
-- Ready-made games for managers, switched off
-- ----------------------------------------------------------------------
INSERT INTO public.gamification_games (id, name, description, start_date, end_date, category, is_active, is_all_territories, points_to_rupee_conversion) VALUES
  (public.gam_ref('game','team_ptv'), 'Team PTV', 'Pays a manager for each team member who hits the daily visit bar at the required productive rate.', '2026-11-01', '2027-03-31', 'visits', false, true, 1.0),
  (public.gam_ref('game','team_beat_growth'), 'Monthly beat revenue growth', 'Pays a manager for every beat under them that grows month on month and is big enough to count.', '2026-11-01', '2027-03-31', 'beats', false, true, 1.0),
  (public.gam_ref('game','team_joint_sales'), 'Joint sales', 'Pays a manager for each rep given a completed second joint visit in the month, with feedback captured.', '2026-11-01', '2027-03-31', 'visits', false, true, 1.0),
  (public.gam_ref('game','team_target'), 'Team target', 'Pays a manager per team member who meets their own target, once enough of the team has met it.', '2026-11-01', '2027-03-31', 'targets', false, true, 1.0),
  (public.gam_ref('game','team_points'), 'Team points', 'Pays a manager per team member who meets their monthly points target, once enough of the team has.', '2026-11-01', '2027-03-31', 'targets', false, true, 1.0)
ON CONFLICT (id) DO NOTHING;
INSERT INTO public.gamification_actions (id, game_id, action_type, trigger_type, action_name, description, points, is_enabled, is_tiered, eligibility_mode, validity_from, conditions_json, metadata) VALUES
  (public.gam_ref('action','team_ptv'), public.gam_ref('game','team_ptv'), 'team_ptv', 'team_ptv', 'Team member hit the daily visit bar', '5 points per team member who made at least 40 visits that day with at least 75% productive.', 5, true, false, 'all', '2026-11-01',
   '[{"field":"visits_made","operator":">=","value":40},{"field":"productive_pct","operator":">=","value":75}]', '{"cadence":"daily"}'),
  (public.gam_ref('action','team_beat_growth'), public.gam_ref('game','team_beat_growth'), 'team_beat_growth', 'team_beat_growth', 'Beat grew month on month', '50 points per beat that grew at least 30% on last month and either billed the minimum or holds the minimum retailers.', 50, true, false, 'all', '2026-11-01',
   '[{"field":"growth_pct","operator":">=","value":30},{"field":"min_size_met","operator":"is_true"}]', '{"cadence":"monthly","min_beat_revenue":5000,"min_beat_retailers":25}'),
  (public.gam_ref('action','team_joint_sales'), public.gam_ref('game','team_joint_sales'), 'team_joint_sales', 'team_joint_sales', 'Second joint visit completed with a rep', '50 points per rep given a second joint visit covering at least 5 unique retailers with feedback captured, once at least 80% of the team has been covered.', 50, true, false, 'all', '2026-11-01',
   '[{"field":"joint_visits","operator":">=","value":2},{"field":"unique_retailers","operator":">=","value":5},{"field":"feedback_complete","operator":"is_true"},{"field":"team_covered_pct","operator":">=","value":80}]', '{"cadence":"monthly"}'),
  (public.gam_ref('action','team_target'), public.gam_ref('game','team_target'), 'team_target', 'team_target', 'Team member met their target', '200 points per team member at 100% of their target, once at least 75% of the team has met theirs.', 200, true, false, 'all', '2026-11-01',
   '[{"field":"achievement_pct","operator":">=","value":100},{"field":"team_met_pct","operator":">=","value":75}]', '{"cadence":"monthly"}'),
  (public.gam_ref('action','team_points'), public.gam_ref('game','team_points'), 'team_points', 'team_points', 'Team member met their points target', '100 points per team member who reached their monthly points target, once at least 75% of the team has.', 100, true, false, 'all', '2026-11-01',
   '[{"field":"points_target_met","operator":"is_true"},{"field":"team_met_pct","operator":">=","value":75}]', '{"cadence":"monthly"}')
ON CONFLICT (id) DO NOTHING;

-- ----------------------------------------------------------------------
-- Invoice numbers carry on where they stopped
-- ----------------------------------------------------------------------
-- The numbering cut every number to three digits, so the counter ran far ahead of the last bill.
-- Without this step the next bill would skip tens of thousands of numbers.
DO $$
DECLARE v_high bigint; v_last bigint;
BEGIN
  SELECT max(substring(n.invoice_number from '-(\d+)$')::bigint) INTO v_high
    FROM (SELECT invoice_number FROM public.orders UNION ALL SELECT invoice_number FROM public.invoices) n
   WHERE n.invoice_number ~ '^INV\d{4}-\d{1,9}$';
  SELECT last_value INTO v_last FROM public.invoice_number_seq;
  IF v_high IS NOT NULL AND v_last > v_high * 10 THEN PERFORM setval('public.invoice_number_seq', v_high, true); END IF;
END $$;

-- ----------------------------------------------------------------------
-- The access watch knows the replaced rules
-- ----------------------------------------------------------------------
-- The watch (switched off today) compares each table with a list of rule names. This update replaced a few of them.
UPDATE public.rls_baseline b SET policy_names = p.names, snapshot_at = now()
  FROM (SELECT c.relname::text t, COALESCE((SELECT array_agg(pp.policyname::text ORDER BY pp.policyname) FROM pg_policies pp WHERE pp.schemaname = 'public' AND pp.tablename = c.relname), '{}'::text[]) names
          FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r') p
 WHERE p.t = b.table_name AND EXISTS (SELECT 1 FROM unnest(b.policy_names) n WHERE NOT (n = ANY (p.names)));

-- ----------------------------------------------------------------------
-- Feature switches that do not exist yet. Switches that exist keep their position.
-- ----------------------------------------------------------------------
INSERT INTO public.feature_flags (feature_key, feature_name, description, category, is_enabled) VALUES
  ('attendance', 'Attendance', 'Attendance check-in/check-out module', 'navigation', true),
  ('my_visit', 'My Visit', 'Visit management and retailer visits', 'navigation', true),
  ('all_retailers', 'All Retailers', 'View and manage all retailers', 'navigation', true),
  ('my_target', 'My Target', 'View personal sales targets', 'navigation', true),
  ('target_vs_actual', 'Target Vs Actual', 'Performance dashboard comparing targets to actuals', 'navigation', true),
  ('analytics', 'Analytics', 'Sales and performance analytics', 'navigation', true),
  ('primary_orders', 'Primary Orders', 'Primary order placement', 'navigation', true),
  ('territories', 'Territories', 'Territory and distributor management', 'navigation', true),
  ('gps_track', 'GPS Track', 'GPS tracking and journey playback', 'navigation', true),
  ('my_beats', 'My Beats', 'Beat route management', 'navigation', true),
  ('competition_master', 'Competition Master', 'Competition tracking', 'navigation', true),
  ('schemes', 'Schemes', 'Product schemes and offers', 'navigation', true),
  ('expenses', 'Expenses', 'Expense management and claims', 'navigation', true),
  ('gamification', 'Gamification / Leaderboard', 'Gamification and leaderboard features', 'navigation', true),
  ('competency', 'My Competency', 'Competency dashboard and assessments', 'navigation', true),
  ('recycle_bin', 'Recycle Bin', 'Deleted items recovery', 'navigation', true),
  ('communication_center_module', 'Communication Center', 'WhatsApp messaging, Journey Builder, and Meta Ads/organic posting module', 'general', true),
  ('influencers_module', 'Influencers', 'Manage plumbers, painters, electricians and other influencers', 'general', true),
  ('employees_module', 'Employees Directory', 'Company staff directory including non-user records', 'general', true),
  ('influencer_portal', 'Influencer Portal', 'Phone-OTP portal for influencers', 'general', true),
  ('price_books_enabled', 'Price Books for Order Entry', 'When on, order lines are priced from the retailer''s resolved price book (with quantity slabs) instead of the product default price. Falls back to the product default when no price book row matches.', 'pricing', false),
  ('price_book_only_ordering', 'Order only from price books', 'When on, only products in the customer''s price book can be ordered, at that book''s price. The product master price is never used.', 'pricing', false),
  ('auto_standard_price_book', 'Add complete products to the standard price book', 'When on, a product is added to the standard price book as soon as its name, SKU, category, unit, GST and price are filled in.', 'pricing', false),
  ('visit_check_in_mandatory', 'Visit Check-In Mandatory', 'Require check-in before any visit action', 'process', false)
ON CONFLICT (feature_key) DO NOTHING;

-- ----------------------------------------------------------------------
-- Who may use the new screens. Existing permissions are not touched.
-- ----------------------------------------------------------------------
INSERT INTO public.profile_object_permissions (profile_id, object_name, permission_type, parent_module, can_read, can_create, can_edit, can_delete, can_view_all, can_modify_all)
SELECT sp.id, v.object_name, v.permission_type, v.parent_module, v.can_read, v.can_create, v.can_edit, v.can_delete, v.can_view_all, v.can_modify_all
FROM (VALUES
  ('Field Sales Executive', 'action_activity_delete', 'action', NULL::text, true, false, false, true, false, false),
  ('Product Manager', 'action_activity_delete', 'action', NULL, true, true, true, true, false, false),
  ('Sales Manager', 'action_activity_delete', 'action', NULL, true, false, false, true, false, false),
  ('System Administrator', 'action_activity_delete', 'action', NULL, true, true, true, true, false, false),
  ('Field Sales Executive', 'action_activity_edit', 'action', NULL, true, true, true, false, false, false),
  ('Product Manager', 'action_activity_edit', 'action', NULL, true, true, true, true, false, false),
  ('Sales Manager', 'action_activity_edit', 'action', NULL, true, true, true, false, false, false),
  ('System Administrator', 'action_activity_edit', 'action', NULL, true, true, true, true, false, false),
  ('System Administrator', 'action_beat_designer', 'feature', 'my_beats', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_journey_builder', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_journey_publish', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_meta_connection', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_meta_post', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_meta', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_whatsapp_send', 'action', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'action_communication_center_whatsapp', 'action', 'communication_center', true, true, true, true, true, true),
  ('Field Sales Executive', 'action_distributor_visit_create', 'action', 'my_visit', true, true, true, false, false, false),
  ('Sales Manager', 'action_distributor_visit_create', 'action', 'my_visit', true, true, true, false, false, false),
  ('System Administrator', 'action_distributor_visit_create', 'action', 'my_visit', true, true, true, false, false, false),
  ('Field Sales Executive', 'action_order_cancel', 'action', 'primary_orders', true, false, true, false, false, false),
  ('Product Manager', 'action_order_cancel', 'action', 'primary_orders', true, false, true, false, false, false),
  ('Sales Manager', 'action_order_cancel', 'action', 'primary_orders', true, false, true, false, false, false),
  ('System Administrator', 'action_order_cancel', 'action', 'primary_orders', true, true, true, true, true, true),
  ('Sales Manager', 'action_primary_order_on_behalf', 'action', 'primary_orders', true, true, false, false, false, false),
  ('System Administrator', 'action_primary_order_on_behalf', 'action', 'primary_orders', true, true, false, false, false, false),
  ('System Administrator', 'action_retailer_merge', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'admin_db_health', 'feature', NULL, true, true, true, true, true, false),
  ('System Administrator', 'beat_designer', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_agentic_marketing_create', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_agentic_marketing_settings', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_agentic_marketing_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_agentic_marketing', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_gads_manage', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_gads_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_gads', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_journey_builder', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_journey_create', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_journey_delete', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_journey_publish', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_journey_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_meta_campaigns', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_meta_organic_posts', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_meta_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_metaconn_manage', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_metaconn_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_metaconn', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_meta', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_whatsapp_config', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_whatsapp_send', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_whatsapp_templates', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_whatsapp_view', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'comm_whatsapp', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'module_communication_center', 'module', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'retailer_duplicate_cleanup', 'feature', NULL, true, true, true, true, true, true),
  ('System Administrator', 'widget_communication_center_journey_tab', 'widget', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'widget_communication_center_meta_tab', 'widget', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'widget_communication_center_metaconn_tab', 'widget', 'communication_center', true, true, true, true, true, true),
  ('System Administrator', 'widget_communication_center_whatsapp_tab', 'widget', 'communication_center', true, true, true, true, true, true)
) v(profile_name, object_name, permission_type, parent_module, can_read, can_create, can_edit, can_delete, can_view_all, can_modify_all)
JOIN public.security_profiles sp ON sp.name = v.profile_name
ON CONFLICT (profile_id, object_name, permission_type) DO NOTHING;

-- ----------------------------------------------------------------------
-- Visits that belong to an event get the link the new screens use
-- ----------------------------------------------------------------------
-- Only the link is filled in, so nothing that reacts to a visit may run.
DO $$
DECLARE t name; v_on name[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.activity_events e JOIN public.visits v ON v.id = e.visit_id WHERE v.activity_event_id IS NULL) THEN RETURN; END IF;
  SELECT array_agg(tgname) INTO v_on FROM pg_trigger WHERE tgrelid = 'public.visits'::regclass AND NOT tgisinternal AND tgenabled = 'O';
  FOREACH t IN ARRAY v_on LOOP EXECUTE format('ALTER TABLE public.visits DISABLE TRIGGER %I', t); END LOOP;
  UPDATE public.visits v SET activity_event_id = e.id FROM public.activity_events e WHERE e.visit_id = v.id AND v.activity_event_id IS NULL;
  FOREACH t IN ARRAY v_on LOOP EXECUTE format('ALTER TABLE public.visits ENABLE TRIGGER %I', t); END LOOP;
END $$;

-- ----------------------------------------------------------------------
-- Scheduled jobs that work inside the database
-- ----------------------------------------------------------------------
SELECT cron.schedule('gam-expire-points', '15 0 * * *', $job$SELECT public.gam_expire_points();$job$);
SELECT cron.schedule('gam-refresh-leaderboard', '0 * * * *', $job$SELECT public.gam_refresh_leaderboard('month');$job$);
SELECT cron.schedule('sync-user-period-targets', '45 0 * * *', $job$SELECT public.sync_user_period_targets_from_business_plans();$job$);
SELECT cron.schedule('gam-target-tiers', '30 1 * * *', $job$SELECT public.gam_evaluate_target_tiers(to_char(now() - interval '1 month', 'YYYY-MM')) + public.gam_evaluate_target_tiers(to_char(now(), 'YYYY-MM'));$job$);
SELECT cron.schedule('gam-period-reset', '45 0 * * *', $job$SELECT public.gam_run_period_reset();$job$);
SELECT cron.schedule('loyalty-record-tier-awards', '30 1 * * *', $job$SELECT public.loyalty_record_tier_awards();$job$);
SELECT cron.schedule('journeys-purge-deleted', '30 20 * * *', $job$SELECT public.purge_deleted_journeys(30);$job$);
SELECT cron.schedule('gam-team-ptv-daily', '45 1 * * *', $job$select count(*) from public.gam_eval_team_ptv()$job$);
SELECT cron.schedule('gam-team-monthly', '0 2 * * *', $job$select count(*) from public.gam_eval_team_monthly()$job$);
SELECT cron.schedule('gam-team-monthly-close', '30 2 1 * *', $job$select count(*) from public.gam_eval_team_monthly(
      (date_trunc('month', (now() at time zone 'Asia/Kolkata')) - interval '1 month')::date)$job$);

NOTIFY pgrst, 'reload schema';
COMMIT;
