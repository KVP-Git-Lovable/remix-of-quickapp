import { supabase } from "@/integrations/supabase/client";

// Extracted from MarketingContactsTab's bulkAddToListView so the same
// "mark these contacts as members of this List View" logic can be reused
// when seeding a brand-new List View straight from a selection.
export async function addContactsToListView(
  contactIds: string[],
  listViewId: string,
  listViewName: string,
): Promise<{ error?: string }> {
  if (contactIds.length === 0) return {};
  const members = contactIds.map((id) => ({ list_view_id: listViewId, contact_id: id }));
  const { error } = await supabase
    .from("marketing_contact_list_view_members")
    .upsert(members, { onConflict: "list_view_id,contact_id", ignoreDuplicates: true });
  if (error) return { error: error.message };
  const logs = contactIds.map((id) => ({ contact_id: id, type: "list_view_added", body: `Added to List View "${listViewName}"` }));
  await supabase.from("marketing_leads_activity_log").insert(logs);
  return {};
}
