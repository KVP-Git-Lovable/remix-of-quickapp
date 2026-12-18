import { useState, useEffect, useMemo } from 'react';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useTableQuery, type TableColumn } from '@/lib/tableKit';
import { TableToolbar } from '@/components/table/TableToolbar';
import { SortableHead } from '@/components/table/SortableHead';
import { ColumnFilterButton } from '@/components/table/ColumnFilterButton';
import { useNavigate } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { offerText as sharedOfferText, schemeTypeLabel } from '@/lib/schemes/schemeText';
import { supabase } from '@/integrations/supabase/client';
import { moveToRecycleBin } from '@/utils/recycleBinUtils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Checkbox } from '@/components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from 'sonner';
import { fetchAllPaginated } from '@/utils/fetchAllPaginated';
import { getSchemeProductLabel } from '@/utils/schemeProductLabel';
import { Plus, Edit2, Trash2, Gift, Search, Loader2, AlertTriangle, TrendingUp, Calendar, Globe, MapPin, Settings, Bot, Sparkles, RefreshCw } from 'lucide-react';
import { SchemeFormFields } from './SchemeFormFields';
import { OtherFreeProductsManagement } from './OtherFreeProductsManagement';
import { SchemeDetailsDisplay } from './SchemeDetailsDisplay';
import { SchemeApplicabilitySelector, ApplicabilityRule } from './SchemeApplicabilitySelector';
import { SchemePolicyConfig } from './SchemePolicyConfig';
import { OrderEditPolicyConfig } from './OrderEditPolicyConfig';
import { AISuggestionCard } from './AISuggestionCard';
import { AISuggestionReview } from './AISuggestionReview';
import { useAISchemeSuggestions, AISchemeSuggestion } from '@/hooks/useAISchemeSuggestions';

interface ProductCategory {
  id: string;
  name: string;
  description: string;
}

interface Product {
  id: string;
  sku: string;
  name: string;
  description: string;
  category_id: string;
  rate: number;
  unit: string;
  is_active: boolean;
  type?: 'product' | 'variant';
  parent_product_id?: string;
}

interface ProductScheme {
  id: string;
  product_id?: string;
  product?: Product;
  variant_id?: string;
  category_id?: string;
  category?: ProductCategory;
  name: string;
  description: string;
  scheme_type: string;
  condition_quantity: number;
  quantity_condition_type?: string;
  discount_percentage: number;
  discount_amount: number;
  free_quantity: number;
  buy_quantity: number;
  free_product_id?: string;
  other_free_product_id?: string;
  free_product_source?: 'catalogue' | 'other';
  free_product_selection_mode?: 'fixed' | 'user_choice';
  free_target_product_ids?: string[];
  free_target_other_product_ids?: string[];
  bundle_product_ids: string[];
  bundle_discount_amount: number;
  bundle_discount_percentage: number;
  target_product_ids?: string[];
  tier_data: Array<{
    min_qty: number;
    max_qty: number;
    discount_percentage: number;
  }>;
  is_first_order_only: boolean;
  validity_days?: number;
  min_order_value: number;
  is_active: boolean;
  start_date: string;
  end_date: string;
}

// A scheme's is_active flag alone doesn't reflect whether its date window has
// lapsed — Order Entry already excludes expired schemes, so Scheme Master's
// counts/badges must agree or admins see "Active" schemes reps can't actually use.
const isCurrentlyActive = (scheme: Pick<ProductScheme, 'is_active' | 'start_date' | 'end_date'>) => {
  if (!scheme.is_active) return false;
  const now = new Date();
  const startDate = scheme.start_date ? new Date(scheme.start_date) : null;
  let endDate: Date | null = null;
  if (scheme.end_date) {
    endDate = new Date(scheme.end_date);
    endDate.setHours(23, 59, 59, 999);
  }
  if (startDate && now < startDate) return false;
  if (endDate && now > endDate) return false;
  return true;
};

const initialSchemeForm = {
  id: '',
  product_id: '',
  variant_id: 'all',
  category_id: '',
  name: '',
  description: '',
  scheme_type: 'percentage_discount',
  condition_quantity: 0,
  condition_unit: 'kg',
  quantity_condition_type: 'more_than',
  discount_percentage: 0,
  discount_amount: 0,
  free_quantity: 0,
  free_quantity_unit: 'kg',
  buy_quantity: 0,
  buy_quantity_unit: 'kg',
  free_product_id: '',
  other_free_product_id: '',
  free_product_source: 'catalogue' as 'catalogue' | 'other',
  free_product_selection_mode: 'fixed' as 'fixed' | 'user_choice',
  free_target_product_ids: [] as string[],
  free_target_other_product_ids: [] as string[],
  bundle_product_ids: [] as string[],
  bundle_discount_amount: 0,
  bundle_discount_percentage: 0,
  tier_data: [] as any[],
  is_first_order_only: false,
  validity_days: null as number | null,
  min_order_value: 0,
  is_active: true,
  show_in_portal: false,
  start_date: '',
  end_date: '',
  // Which level of the trade the scheme belongs to. 'both' keeps the
  // behaviour schemes had before the field existed.
  applies_to: 'both' as 'primary' | 'secondary' | 'both',
  // New applicability fields
  // Deliberately blank. Defaulting to 'global' is how twenty of the
  // twenty-one existing schemes ended up open to everyone: nobody chose it,
  // the form chose for them.
  applicability_type: '' as '' | 'global' | 'targeted' | 'hybrid',
  priority: 0,
  exclusion_group: '',
  // Multi-product fields
  multi_product_mode: false,
  target_product_ids: [] as string[],
  discount_mode: 'same' as 'same' | 'different',
  per_product_discounts: {} as Record<string, { discount_percentage: number }>,
  // Manual per-unit discount fields
  max_discount_per_unit: 0,
  discount_unit: 'kg',
  discount_value_type: 'amount' as 'amount' | 'percentage',
  discount_gst_mode: null as 'without_gst' | 'with_gst' | null,
};

export const SchemeMaster = () => {
  const navigate = useNavigate();
  /**
   * An existing scheme opens read-only.
   *
   * Every field was live the moment the dialog opened, so a stray click in a
   * quantity box changed a running scheme with nothing to confirm it. Editing
   * is now a deliberate act; creating a new one starts unlocked, because
   * there is nothing yet to protect.
   */
  const [editUnlocked, setEditUnlocked] = useState(false);
  const [schemes, setSchemes] = useState<ProductScheme[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<ProductCategory[]>([]);
  const [otherFreeProducts, setOtherFreeProducts] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  
  // Dialog states
  const [isSchemeDialogOpen, setIsSchemeDialogOpen] = useState(false);
  const [schemeForm, setSchemeForm] = useState(initialSchemeForm);
  const [deleteConfirm, setDeleteConfirm] = useState<{
    open: boolean;
    id: string;
    name: string;
  }>({ open: false, id: '', name: '' });

  // Filter states
  const [searchQuery, setSearchQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');

  // Applicability state
  const [applicabilityRules, setApplicabilityRules] = useState<ApplicabilityRule[]>([]);

  // Bulk action states
  const [selectedSchemes, setSelectedSchemes] = useState<string[]>([]);
  const [bulkActionLoading, setBulkActionLoading] = useState(false);

  // Main tab state
  const [mainTab, setMainTab] = useState('manual');

  // AI Suggestions
  const {
    suggestions: aiSuggestions,
    isLoading: aiLoading,
    isAnalyzing,
    triggerAnalysis,
    approveSuggestion,
    rejectSuggestion,
    isApproving,
    isRejecting
  } = useAISchemeSuggestions();

  // AI Review dialog state
  const [reviewingSuggestion, setReviewingSuggestion] = useState<AISchemeSuggestion | null>(null);
  const [reviewMode, setReviewMode] = useState<'preview' | 'edit'>('preview');
  const [isReviewOpen, setIsReviewOpen] = useState(false);

  useEffect(() => {
    fetchData();
  }, []);

  const fetchData = async () => {
    try {
      setLoading(true);
      await Promise.all([fetchSchemes(), fetchProducts(), fetchCategories(), fetchOtherFreeProducts()]);
    } catch (error) {
      console.error('Error fetching data:', error);
      toast.error('Failed to fetch data');
    } finally {
      setLoading(false);
    }
  };

  const fetchSchemes = async () => {
    const { data, error } = await supabase
      .from('product_schemes')
      .select(`
        *,
        product:products!product_schemes_product_id_fkey(*),
        category:product_categories(*),
        free_product:products!product_schemes_free_product_id_fkey(*),
        other_free_product:scheme_free_products(*)
      `)
      .order('name');

    if (error) throw error;
    setSchemes((data as any) || []);
  };

  const fetchOtherFreeProducts = async () => {
    const { data, error } = await supabase
      .from('scheme_free_products')
      .select('*')
      .eq('is_active', true)
      .order('name');

    if (error) {
      console.error('[SchemeMaster] fetchOtherFreeProducts error:', error);
      return;
    }
    setOtherFreeProducts(data || []);
  };

  const fetchProducts = async () => {
    // Fetch base products (paginated to bypass PostgREST 1k cap)
    let productsData: any[] = [];
    try {
      productsData = await fetchAllPaginated<any>((from, to) =>
        supabase
          .from('products')
          .select('id, sku, name, description, category_id, rate, base_unit, is_active')
          .eq('is_active', true)
          .order('name')
          .range(from, to)
      );
    } catch (productsError) {
      console.error('[SchemeMaster] fetchProducts products error:', productsError);
    }

    // Fetch product variants (don't let this block the whole list if it errors)
    let variantsData: any[] = [];
    try {
      variantsData = await fetchAllPaginated<any>((from, to) =>
        supabase
          .from('product_variants')
          .select(`
            id,
            sku,
            variant_name,
            product_id,
            price,
            is_active,
            product:products!product_id(name, category_id, base_unit)
          `)
          .eq('is_active', true)
          .order('variant_name')
          .range(from, to)
      );
    } catch (e) {
      console.warn('[SchemeMaster] fetchProducts variants threw (continuing without variants):', e);
    }

    // Combine products and variants into unified list
    const baseProducts: Product[] = (productsData || []).map(p => ({
      id: p.id,
      sku: p.sku,
      name: p.name,
      description: p.description || '',
      category_id: p.category_id || '',
      rate: p.rate,
      unit: p.base_unit || '',
      is_active: p.is_active,
      type: 'product' as const
    }));

    const variantProducts: Product[] = (variantsData || []).map((v: any) => ({
      id: v.id,
      sku: v.sku || '',
      name: v.variant_name,
      description: '',
      category_id: v.product?.category_id || '',
      rate: v.price || 0,
      unit: v.product?.base_unit || '',
      is_active: v.is_active,
      type: 'variant' as const,
      parent_product_id: v.product_id
    }));

    // Combine and sort alphabetically
    const allProducts = [...baseProducts, ...variantProducts].sort((a, b) =>
      a.name.localeCompare(b.name)
    );

    console.log('[SchemeMaster] fetchProducts loaded', { products: baseProducts.length, variants: variantProducts.length });
    setProducts(allProducts);
  };


  const fetchCategories = async () => {
    const { data, error } = await supabase
      .from('product_categories')
      .select('*')
      .order('name');
    
    if (error) throw error;
    setCategories(data || []);
  };

  const handleSchemeSubmit = async () => {
    try {
      // Who it reaches is now a decision, not a default.
      if (!schemeForm.applicability_type) {
        toast.error('Choose who this scheme is for — Everyone, or a chosen list — under "How widely it applies"');
        return;
      }
      if (schemeForm.applicability_type === 'targeted' && applicabilityRules.length === 0) {
        toast.error('This is set to a chosen list but nothing is chosen, so it would never fire. Pick at least one target.');
        return;
      }
      // Validate BOGO: must have buy qty, free qty, and free product set or it silently no-ops.
      if (schemeForm.scheme_type === 'buy_x_get_y_free' || schemeForm.scheme_type === 'buy_get_free') {
        const missing: string[] = [];
        if (!schemeForm.buy_quantity || schemeForm.buy_quantity <= 0) missing.push('Buy quantity');
        if (!schemeForm.free_quantity || schemeForm.free_quantity <= 0) missing.push('Free quantity');
        const freeProductSet = schemeForm.free_product_selection_mode === 'user_choice'
          ? (schemeForm.free_target_product_ids?.length > 0 || schemeForm.free_target_other_product_ids?.length > 0)
          : (schemeForm.free_product_source === 'other' ? !!schemeForm.other_free_product_id : !!schemeForm.free_product_id);
        if (!freeProductSet) missing.push('Free product');
        if (missing.length) {
          toast.error('Scheme incomplete', {
            description: `Please set: ${missing.join(', ')}. Without these the offer will not apply at checkout.`,
          });
          return;
        }

      }

      let schemeId = schemeForm.id;

      
      // Determine product_id and target_product_ids based on mode
      const isMultiProduct = schemeForm.multi_product_mode && (schemeForm.target_product_ids || []).length > 0;
      const productId = isMultiProduct ? null : (schemeForm.product_id || null);
      const targetProductIds = isMultiProduct ? schemeForm.target_product_ids : null;
      const perProductDiscounts = isMultiProduct && schemeForm.discount_mode === 'different'
        ? schemeForm.per_product_discounts
        : null;

      // Resolve the Free Product (Y) picker value. The unified products list
      // mixes base products and variants; a variant's own id must NOT land in
      // free_product_id (FK -> products.id) or the save fails. 'same' means
      // "the scheme's own product".
      const usesCatalogueFree =
        schemeForm.free_product_selection_mode !== 'user_choice' &&
        schemeForm.free_product_source !== 'other';
      let freeProductId: string | null = null;
      let freeVariantId: string | null = null;
      if (usesCatalogueFree && schemeForm.free_product_id) {
        const sel = schemeForm.free_product_id;
        if (sel === 'same') {
          if (!productId) {
            toast.error('"Same Product (Free)" needs the scheme to target one specific product — pick an explicit free product instead.');
            return;
          }
          freeProductId = productId;
          freeVariantId = schemeForm.variant_id && schemeForm.variant_id !== 'all' ? schemeForm.variant_id : null;
        } else {
          const entry: any = products.find(p => p.id === sel);
          if (entry?.type === 'variant' && entry.parent_product_id) {
            freeProductId = entry.parent_product_id;
            freeVariantId = entry.id;
          } else {
            freeProductId = sel;
          }
        }
      }
      // Spread-friendly so the generated row type (which predates free_variant_id)
      // doesn't reject the key.
      const freeProductFields: any = {
        free_product_id: usesCatalogueFree ? freeProductId : null,
        free_variant_id: usesCatalogueFree ? freeVariantId : null,
      };
      
      if (schemeForm.id) {
        const { error } = await supabase
          .from('product_schemes')
          .update({
            product_id: productId,
            variant_id: schemeForm.variant_id === 'all' ? null : schemeForm.variant_id,
            category_id: schemeForm.category_id || null,
            name: schemeForm.name,
            description: schemeForm.description,
            scheme_type: schemeForm.scheme_type,
            condition_quantity: schemeForm.condition_quantity,
            quantity_condition_type: schemeForm.quantity_condition_type,
            discount_percentage: schemeForm.discount_percentage,
            discount_amount: schemeForm.discount_amount,
            free_quantity: schemeForm.free_quantity,
            free_quantity_unit: schemeForm.free_quantity_unit || 'kg',
            buy_quantity: schemeForm.buy_quantity,
            buy_quantity_unit: schemeForm.buy_quantity_unit || 'kg',
            ...freeProductFields,
            other_free_product_id: (schemeForm.free_product_selection_mode !== 'user_choice' && schemeForm.free_product_source === 'other') ? (schemeForm.other_free_product_id || null) : null,
            free_product_source: schemeForm.free_product_source || 'catalogue',
            free_product_selection_mode: schemeForm.free_product_selection_mode || 'fixed',
            free_target_product_ids: schemeForm.free_product_selection_mode === 'user_choice' ? (schemeForm.free_target_product_ids || []) : null,
            free_target_other_product_ids: schemeForm.free_product_selection_mode === 'user_choice' ? (schemeForm.free_target_other_product_ids || []) : null,
            bundle_product_ids: schemeForm.bundle_product_ids,
            bundle_discount_amount: schemeForm.bundle_discount_amount,
            bundle_discount_percentage: schemeForm.bundle_discount_percentage,
            tier_data: schemeForm.tier_data,
            is_first_order_only: schemeForm.is_first_order_only,
            validity_days: schemeForm.validity_days,
            min_order_value: schemeForm.min_order_value,
            is_active: schemeForm.is_active,
            show_in_portal: schemeForm.show_in_portal,
            start_date: schemeForm.start_date || null,
            end_date: schemeForm.end_date || null,
            applies_to: schemeForm.applies_to,
            applicability_type: schemeForm.applicability_type,
            priority: schemeForm.priority,
            exclusion_group: schemeForm.exclusion_group || null,
            target_product_ids: targetProductIds,
            per_product_discounts: perProductDiscounts,
            max_discount_per_unit: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (Number(schemeForm.max_discount_per_unit) || 0)
              : null,
            discount_unit: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (schemeForm.discount_unit || 'kg')
              : null,
            discount_value_type: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (schemeForm.discount_value_type === 'percentage' ? 'percentage' : 'amount')
              : null,
            discount_gst_mode: (schemeForm.scheme_type === 'manual_per_unit_discount' && schemeForm.discount_value_type !== 'percentage')
              ? (schemeForm.discount_gst_mode || null)
              : null,
          })
          .eq('id', schemeForm.id);
        
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from('product_schemes')
          .insert({
            product_id: productId,
            variant_id: schemeForm.variant_id === 'all' ? null : schemeForm.variant_id,
            category_id: schemeForm.category_id || null,
            name: schemeForm.name,
            description: schemeForm.description,
            scheme_type: schemeForm.scheme_type,
            condition_quantity: schemeForm.condition_quantity,
            quantity_condition_type: schemeForm.quantity_condition_type,
            discount_percentage: schemeForm.discount_percentage,
            discount_amount: schemeForm.discount_amount,
            free_quantity: schemeForm.free_quantity,
            free_quantity_unit: schemeForm.free_quantity_unit || 'kg',
            buy_quantity: schemeForm.buy_quantity,
            buy_quantity_unit: schemeForm.buy_quantity_unit || 'kg',
            ...freeProductFields,
            other_free_product_id: (schemeForm.free_product_selection_mode !== 'user_choice' && schemeForm.free_product_source === 'other') ? (schemeForm.other_free_product_id || null) : null,
            free_product_source: schemeForm.free_product_source || 'catalogue',
            free_product_selection_mode: schemeForm.free_product_selection_mode || 'fixed',
            free_target_product_ids: schemeForm.free_product_selection_mode === 'user_choice' ? (schemeForm.free_target_product_ids || []) : null,
            free_target_other_product_ids: schemeForm.free_product_selection_mode === 'user_choice' ? (schemeForm.free_target_other_product_ids || []) : null,
            bundle_product_ids: schemeForm.bundle_product_ids,
            bundle_discount_amount: schemeForm.bundle_discount_amount,
            bundle_discount_percentage: schemeForm.bundle_discount_percentage,
            tier_data: schemeForm.tier_data,
            is_first_order_only: schemeForm.is_first_order_only,
            validity_days: schemeForm.validity_days,
            min_order_value: schemeForm.min_order_value,
            is_active: schemeForm.is_active,
            show_in_portal: schemeForm.show_in_portal,
            start_date: schemeForm.start_date || null,
            end_date: schemeForm.end_date || null,
            applies_to: schemeForm.applies_to,
            applicability_type: schemeForm.applicability_type,
            priority: schemeForm.priority,
            exclusion_group: schemeForm.exclusion_group || null,
            target_product_ids: targetProductIds,
            per_product_discounts: perProductDiscounts,
            max_discount_per_unit: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (Number(schemeForm.max_discount_per_unit) || 0)
              : null,
            discount_unit: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (schemeForm.discount_unit || 'kg')
              : null,
            discount_value_type: schemeForm.scheme_type === 'manual_per_unit_discount'
              ? (schemeForm.discount_value_type === 'percentage' ? 'percentage' : 'amount')
              : null,
            discount_gst_mode: (schemeForm.scheme_type === 'manual_per_unit_discount' && schemeForm.discount_value_type !== 'percentage')
              ? (schemeForm.discount_gst_mode || null)
              : null,
          })
          .select('id')
          .single();
        
        if (error) throw error;
        schemeId = data?.id;
      }

      // Save applicability rules
      if (schemeId && schemeForm.applicability_type === 'targeted' && applicabilityRules.length > 0) {
        // Delete existing rules
        await supabase.from('scheme_applicability').delete().eq('scheme_id', schemeId);
        
        // Insert new rules
        const rulesToInsert = applicabilityRules.map(rule => ({
          scheme_id: schemeId,
          applicability_level: rule.level,
          entity_id: rule.entityId || null,
          entity_name: rule.entityName,
          include_children: rule.includeChildren
        }));

        const { error: applicabilityError } = await supabase.from('scheme_applicability').insert(rulesToInsert);
        if (applicabilityError) {
          toast.error('Scheme saved, but targeting rules failed to save', {
            description: applicabilityError.message,
          });
        }
      } else if (schemeId && schemeForm.applicability_type === 'global') {
        // Clear rules if global
        await supabase.from('scheme_applicability').delete().eq('scheme_id', schemeId);
      }

      toast.success(schemeForm.id ? 'Scheme updated successfully' : 'Scheme created successfully');
      setIsSchemeDialogOpen(false);
      setSchemeForm(initialSchemeForm);
      setApplicabilityRules([]);
      fetchSchemes();
    } catch (error: any) {
      console.error('Error saving scheme:', error);
      toast.error(error?.message || error?.details || 'Failed to save scheme');
    }
  };

  const handleDeleteScheme = async (id: string, name: string) => {
    setDeleteConfirm({ open: true, id, name });
  };

  const executeDeleteScheme = async () => {
    try {
      const schemeData = schemes.find(s => s.id === deleteConfirm.id);
      if (schemeData) {
        await moveToRecycleBin({
          tableName: 'product_schemes',
          recordId: deleteConfirm.id,
          recordData: schemeData,
          moduleName: 'Product Schemes',
          recordName: schemeData.name
        });
      }
      
      const { error } = await supabase
        .from('product_schemes')
        .delete()
        .eq('id', deleteConfirm.id);
      
      if (error) throw error;
      toast.success('Scheme moved to recycle bin');
      fetchSchemes();
      setDeleteConfirm({ open: false, id: '', name: '' });
    } catch (error) {
      console.error('Error deleting scheme:', error);
      toast.error('Failed to delete scheme');
    }
  };

  const handleBulkActivate = async (activate: boolean) => {
    if (selectedSchemes.length === 0) {
      toast.error('Please select schemes first');
      return;
    }
    
    try {
      setBulkActionLoading(true);
      const { error } = await supabase
        .from('product_schemes')
        .update({ is_active: activate })
        .in('id', selectedSchemes);
      
      if (error) throw error;
      toast.success(`${selectedSchemes.length} scheme(s) ${activate ? 'activated' : 'deactivated'}`);
      setSelectedSchemes([]);
      fetchSchemes();
    } catch (error) {
      console.error('Error updating schemes:', error);
      toast.error('Failed to update schemes');
    } finally {
      setBulkActionLoading(false);
    }
  };

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedSchemes(filteredSchemes.map(s => s.id));
    } else {
      setSelectedSchemes([]);
    }
  };

  const handleSelectScheme = (id: string, checked: boolean) => {
    if (checked) {
      setSelectedSchemes([...selectedSchemes, id]);
    } else {
      setSelectedSchemes(selectedSchemes.filter(s => s !== id));
    }
  };

  /**
   * Who each scheme is aimed at.
   *
   * Four separate things decide it and none of them were on screen together:
   * applies_to (which level of the trade), show_in_portal (whether a shop can
   * see it themselves), applicability_type (global or targeted) and the rows
   * in scheme_applicability (which territory, beat or salesperson).
   */
  const [targets, setTargets] = useState<Record<string, { level: string; name: string }[]>>({});
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase
        .from('scheme_applicability')
        .select('scheme_id, applicability_level, entity_name');
      if (error) { console.error('scheme targets failed', error); return; }
      const m: Record<string, { level: string; name: string }[]> = {};
      ((data as any[]) || []).forEach((r) => {
        (m[r.scheme_id] ??= []).push({
          level: r.applicability_level, name: r.entity_name || '—',
        });
      });
      setTargets(m);
    })();
  }, []);

  /** How many shops and distributors exist, for the reach summary. */
  const [universe, setUniverse] = useState<{ retailers: number; distributors: number }>(
    { retailers: 0, distributors: 0 });
  useEffect(() => {
    (async () => {
      const [r, d] = await Promise.all([
        supabase.from('retailers').select('id', { count: 'exact', head: true })
          .eq('status', 'active'),
        supabase.from('distributors').select('id', { count: 'exact', head: true })
          .is('archived_at', null),
      ]);
      setUniverse({ retailers: r.count ?? 0, distributors: d.count ?? 0 });
    })();
  }, []);

  /** Distributors whose price book would hide this scheme's products. */
  const [catalogueGaps, setCatalogueGaps] = useState<
    { distributor_name: string; price_book_name: string;
      products_missing: number; products_total: number }[]>([]);
  useEffect(() => {
    const ids: string[] = [
      ...(schemeForm.product_id ? [schemeForm.product_id] : []),
      ...((schemeForm.target_product_ids as string[]) ?? []),
    ].filter(Boolean);
    if (!isSchemeDialogOpen || ids.length === 0) { setCatalogueGaps([]); return; }
    (async () => {
      const { data, error } = await supabase.rpc('scheme_catalogue_gaps', { p_product_ids: ids });
      if (error) { console.error('catalogue gap check failed', error); return; }
      setCatalogueGaps((data as any[]) ?? []);
    })();
  }, [isSchemeDialogOpen, schemeForm.product_id, schemeForm.target_product_ids]);

  /**
   * Who the scheme lands on, in a sentence, with real counts.
   *
   * "Global" and "Targeted" are the stored values; neither says whether that
   * means every shop, every distributor, or both — and that is the question
   * someone writing a scheme is actually asking.
   */
  const reachSentence = (): string => {
    const level = schemeForm.applies_to || 'both';
    const open = schemeForm.applicability_type === 'global';
    const rules = applicabilityRules as any[];

    const who = open
      ? {
          primary: `all ${universe.distributors} distributor${universe.distributors === 1 ? '' : 's'}`,
          secondary: `all ${universe.retailers} active retailer${universe.retailers === 1 ? '' : 's'}`,
        }
      : (() => {
          const byLevel = new Map<string, number>();
          rules.forEach((r) => byLevel.set(r.level, (byLevel.get(r.level) ?? 0) + 1));
          const parts = Array.from(byLevel.entries())
            .map(([l, n]) => `${n} ${l}${n === 1 ? '' : 's'}`);
          const txt = parts.length ? `the ${parts.join(' and ')} you chose` : 'nobody yet';
          return { primary: txt, secondary: txt };
        })();

    if (!open && rules.length === 0) {
      return 'Nobody — this is set to a chosen list, but nothing has been chosen, '
           + 'so the scheme will never fire. Pick at least one target below.';
    }

    if (level === 'primary') {
      return `${cap(who.primary)}, and only when they buy from the company. `
           + 'Retailers will not get it on their own orders.';
    }
    if (level === 'secondary') {
      return `${cap(who.secondary)}, and only when they buy from a distributor. `
           + 'Distributors will not get it on their primary orders.';
    }
    return `${cap(who.primary)} on primary orders, and ${who.secondary} on secondary orders.`;
  };

  const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

  /** The offer as plain text, for the export and the column's tooltip. */
  /* Shared with the distributor portal, so both screens describe a scheme
     with the same words rather than each keeping their own version. */
  const offerText = (x: any): string => sharedOfferText(x);

  /** A scheme's audience as words, for the column, the filter and the export. */
  const audienceOf = (sc: any): string => {
    const bits: string[] = [];
    const lvl = sc.applies_to ?? 'both';
    bits.push(lvl === 'primary' ? 'Primary (distributor buys)'
            : lvl === 'secondary' ? 'Secondary (retailer buys)'
            : 'Both levels');
    // show_in_portal is the RETAILER-facing customer portal only. A
    // distributor reads every scheme that applies to it in the DMS portal
    // either way, so a flat "not listed in portal" was wrong half the time.
    bits.push(sc.show_in_portal ? 'Advertised to retailers' : 'Not advertised to retailers');
    const t = targets[sc.id] ?? [];
    if (t.length === 0) {
      bits.push(sc.applicability_type === 'targeted' ? 'Targeted — nobody chosen' : 'Everyone');
    } else {
      const byLevel = new Map<string, number>();
      t.forEach((x) => byLevel.set(x.level, (byLevel.get(x.level) ?? 0) + 1));
      byLevel.forEach((n, level) => bits.push(`${n} ${level}${n === 1 ? '' : 's'}`));
    }
    return bits.join(' · ');
  };

  /** Fit score per scheme, from scheme_scoreboard. Loaded once for the list. */
  const [scores, setScores] = useState<Record<string, { score: number; verdict: string; reach: number; qualify: number }>>({});
  useEffect(() => {
    (async () => {
      const { data, error } = await supabase.rpc('scheme_scoreboard', { p_days: 90 });
      if (error) { console.error('scheme scoreboard failed', error); return; }
      const m: Record<string, any> = {};
      ((data as any[]) || []).forEach((r) => {
        m[r.scheme_id] = {
          score: r.score, verdict: r.verdict,
          reach: r.retailers_reached, qualify: r.retailers_qualifying,
        };
      });
      setScores(m);
    })();
  }, []);

  const openEditDialog = (scheme: ProductScheme) => {
    setEditUnlocked(false);
    // Check if this is a multi-product scheme
    const schemeAny = scheme as any;
    const isMultiProduct = schemeAny.target_product_ids && schemeAny.target_product_ids.length > 0;
    const hasPerProductDiscounts = schemeAny.per_product_discounts && Object.keys(schemeAny.per_product_discounts).length > 0;
    
    setSchemeForm({
      id: scheme.id,
      product_id: scheme.product_id || '',
      variant_id: scheme.variant_id || 'all',
      category_id: scheme.category_id || '',
      name: scheme.name,
      description: scheme.description || '',
      scheme_type: scheme.scheme_type,
      condition_quantity: scheme.condition_quantity,
      condition_unit: schemeAny.condition_unit || 'kg',
      quantity_condition_type: scheme.quantity_condition_type || 'more_than',
      discount_percentage: scheme.discount_percentage,
      discount_amount: scheme.discount_amount,
      free_quantity: scheme.free_quantity,
      free_quantity_unit: schemeAny.free_quantity_unit || 'kg',
      buy_quantity: scheme.buy_quantity || 0,
      buy_quantity_unit: schemeAny.buy_quantity_unit || 'kg',
      // Show the variant entry in the picker when the free item is a variant;
      // save() translates it back into free_product_id + free_variant_id.
      free_product_id: schemeAny.free_variant_id || scheme.free_product_id || '',
      other_free_product_id: schemeAny.other_free_product_id || '',
      free_product_source: (schemeAny.free_product_source as 'catalogue' | 'other') || 'catalogue',
      free_product_selection_mode: (schemeAny.free_product_selection_mode as 'fixed' | 'user_choice') || 'fixed',
      free_target_product_ids: schemeAny.free_target_product_ids || [],
      free_target_other_product_ids: schemeAny.free_target_other_product_ids || [],
      bundle_product_ids: scheme.bundle_product_ids || [],
      bundle_discount_amount: scheme.bundle_discount_amount || 0,
      bundle_discount_percentage: scheme.bundle_discount_percentage || 0,
      tier_data: scheme.tier_data || [],
      is_first_order_only: scheme.is_first_order_only || false,
      validity_days: scheme.validity_days || null,
      min_order_value: scheme.min_order_value || 0,
      is_active: scheme.is_active,
      show_in_portal: (scheme as any).show_in_portal ?? false,
      start_date: scheme.start_date || '',
      end_date: scheme.end_date || '',
      applies_to: (schemeAny.applies_to as 'primary' | 'secondary' | 'both') || 'both',
      applicability_type: (schemeAny.applicability_type as 'global' | 'targeted' | 'hybrid') || 'global',
      priority: schemeAny.priority || 0,
      exclusion_group: schemeAny.exclusion_group || '',
      // Multi-product fields
      multi_product_mode: isMultiProduct,
      target_product_ids: schemeAny.target_product_ids || [],
      discount_mode: hasPerProductDiscounts ? 'different' : 'same',
      per_product_discounts: schemeAny.per_product_discounts || {},
      // Manual per-unit discount fields
      max_discount_per_unit: schemeAny.max_discount_per_unit || 0,
      discount_unit: schemeAny.discount_unit || 'kg',
      discount_value_type: (schemeAny.discount_value_type === 'percentage' ? 'percentage' : 'amount') as 'amount' | 'percentage',
      discount_gst_mode: (schemeAny.discount_gst_mode === 'with_gst' ? 'with_gst' : schemeAny.discount_gst_mode === 'without_gst' ? 'without_gst' : null) as 'without_gst' | 'with_gst' | null,
    });
    // Load applicability rules for this scheme
    loadApplicabilityRules(scheme.id);
    // Ensure products list is populated for the edit dialog (multi-product selector)
    if (products.length === 0) {
      fetchProducts();
    }
    if (otherFreeProducts.length === 0) {
      fetchOtherFreeProducts();
    }
    setIsSchemeDialogOpen(true);

  };

  const loadApplicabilityRules = async (schemeId: string) => {
    try {
      const { data } = await supabase
        .from('scheme_applicability')
        .select('*')
        .eq('scheme_id', schemeId);
      
      if (data) {
        setApplicabilityRules(data.map(r => ({
          level: r.applicability_level as ApplicabilityRule['level'],
          entityId: r.entity_id || '',
          entityName: r.entity_name || '',
          includeChildren: r.include_children ?? true
        })));
      } else {
        setApplicabilityRules([]);
      }
    } catch (error) {
      console.error('Error loading applicability rules:', error);
      setApplicabilityRules([]);
    }
  };

  // Filter schemes
  /**
   * The list opens on what is actually running.
   *
   * Most of the book is expired or switched off -- 18 of 21 here -- so the
   * page led with schemes nobody can use and buried the three that matter.
   * The toggle brings the rest back when someone is auditing rather than
   * working.
   */
  const [showInactive, setShowInactive] = useState(false);

  const filteredSchemes = useMemo(() => {
    return schemes.filter(scheme => {
      // The toggle is a floor, not a filter: picking a status explicitly
      // still wins, so "All Status" after switching it on shows everything.
      if (!showInactive && statusFilter === 'all' && !isCurrentlyActive(scheme)) return false;
      const matchesSearch = 
        scheme.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        scheme.description?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        scheme.product?.name?.toLowerCase().includes(searchQuery.toLowerCase());
      
      const matchesType = typeFilter === 'all' || scheme.scheme_type === typeFilter;
      
      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && isCurrentlyActive(scheme)) ||
        (statusFilter === 'inactive' && !isCurrentlyActive(scheme));

      const schemeSource = (scheme as any).source || 'manual';
      const matchesSource = 
        sourceFilter === 'all' ||
        (sourceFilter === 'manual' && schemeSource === 'manual') ||
        (sourceFilter === 'ai' && schemeSource === 'ai_suggested');
      
      return matchesSearch && matchesType && matchesStatus && matchesSource;
    });
  }, [schemes, searchQuery, typeFilter, statusFilter, sourceFilter, showInactive]);

  /**
   * The list's columns, declared once: the headings sort through them, the
   * filter popover builds its controls from their types, and both exports
   * read the same formatters, so none of them can disagree with the table.
   */
  const schemeColumns: TableColumn<any>[] = useMemo(() => [
    { key: 'name', header: 'Scheme Name', type: 'text',
      value: (x) => x.name || '(unnamed)' },
    { key: 'score', header: 'Score', type: 'number', align: 'right',
      value: (x) => scores[x.id]?.score ?? -1,
      format: (x) => (scores[x.id] ? `${scores[x.id].score}/100` : '—') },
    { key: 'verdict', header: 'Verdict', type: 'enum', exportOnly: true,
      value: (x) => scores[x.id]?.verdict ?? 'not scored yet' },
    { key: 'audience', header: 'Applies to', type: 'enum', value: audienceOf },
    { key: 'level', header: 'Level', type: 'enum', exportOnly: true,
      value: (x) => x.applies_to ?? 'both' },
    { key: 'source', header: 'Source', type: 'enum', exportOnly: true,
      value: (x) => (x.source === 'ai_suggested' ? 'AI' : 'Manual') },
    { key: 'products', header: 'Product/Category', type: 'text',
      value: (x) => getSchemeProductLabel(x, products) },
    { key: 'targeting', header: 'Targeting', type: 'enum',
      value: (x) => (x.applicability_type === 'targeted' ? 'Targeted' : 'Global') },
    { key: 'type', header: 'Type', type: 'enum', exportOnly: true,
      value: (x) => schemeTypeLabel(x.scheme_type) },
    { key: 'offer', header: 'The offer', type: 'text', filterable: false,
      // Sorted and exported on the condition, which is the part that orders
      // meaningfully; the benefit reads alongside it in the cell.
      value: (x) => Number(x.buy_quantity ?? x.condition_quantity ?? 0),
      format: (x) => offerText(x) },
    { key: 'status', header: 'Status', type: 'enum',
      value: (x) => (isCurrentlyActive(x) ? 'Active' : x.is_active ? 'Expired' : 'Inactive') },
    { key: 'start_date', header: 'Starts', type: 'date', exportOnly: true,
      value: (x) => x.start_date ?? null },
    { key: 'end_date', header: 'Ends', type: 'date', exportOnly: true,
      value: (x) => x.end_date ?? null },
    { key: 'reach', header: 'Shops reached', type: 'number', align: 'right', exportOnly: true,
      value: (x) => scores[x.id]?.reach ?? 0 },
    { key: 'qualify', header: 'Shops qualifying', type: 'number', align: 'right', exportOnly: true,
      value: (x) => scores[x.id]?.qualify ?? 0 },
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [scores, targets, products]);

  /* Layered over the type/status/source filters above: those decide which
     schemes are in play, this sorts them and filters within a column. */
  const stq = useTableQuery(filteredSchemes, schemeColumns,
    { initialSort: { key: 'score', dir: 'desc' } });
  const visibleSchemeColumns = schemeColumns.filter((c) => !c.exportOnly);

  // Ten to a page. Any change to what is being shown sends the reader back to
  // the first page rather than leaving them on one that no longer exists.
  const PAGE_SIZE = 10;
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(stq.view.length / PAGE_SIZE));
  useEffect(() => { setPage(1); },
    [stq.view.length, stq.search, stq.sort, stq.activeFilterCount]);
  const pageRows = stq.view.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  // Statistics
  const stats = useMemo(() => {
    const now = new Date();
    const sevenDaysFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const aiCount = schemes.filter(s => (s as any).source === 'ai_suggested').length;
    
    return {
      total: schemes.length,
      active: schemes.filter(s => isCurrentlyActive(s)).length,
      inactive: schemes.filter(s => !isCurrentlyActive(s)).length,
      expiringSoon: schemes.filter(s => {
        if (!s.end_date || !s.is_active) return false;
        const endDate = new Date(s.end_date);
        return endDate > now && endDate <= sevenDaysFromNow;
      }).length,
      aiSuggested: aiCount,
      pendingSuggestions: aiSuggestions.length
    };
  }, [schemes, aiSuggestions]);

  // Unique scheme types for filter
  const schemeTypes = useMemo(() => {
    return [...new Set(schemes.map(s => s.scheme_type))];
  }, [schemes]);

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Statistics Cards */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-100 rounded-lg">
                <Gift className="h-5 w-5 text-blue-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.total}</p>
                <p className="text-sm text-muted-foreground">Total Schemes</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-green-100 rounded-lg">
                <TrendingUp className="h-5 w-5 text-green-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.active}</p>
                <p className="text-sm text-muted-foreground">Active</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-gray-100 rounded-lg">
                <Gift className="h-5 w-5 text-gray-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.inactive}</p>
                <p className="text-sm text-muted-foreground">Inactive</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-amber-100 rounded-lg">
                <AlertTriangle className="h-5 w-5 text-amber-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.expiringSoon}</p>
                <p className="text-sm text-muted-foreground">Expiring Soon</p>
              </div>
            </div>
          </CardContent>
        </Card>
        <Card className="border-purple-200 bg-purple-50/30">
          <CardContent className="p-4">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-purple-100 rounded-lg">
                <Bot className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="text-2xl font-bold">{stats.pendingSuggestions}</p>
                <p className="text-sm text-muted-foreground">AI Pending</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Main Tabs */}
      <Tabs value={mainTab} onValueChange={setMainTab} className="w-full">
        <TabsList className="grid w-full grid-cols-4 max-w-2xl">
          <TabsTrigger value="manual" className="flex items-center gap-2">
            <Gift className="h-4 w-4" />
            Manual Schemes
          </TabsTrigger>
          <TabsTrigger value="ai" className="flex items-center gap-2">
            <Bot className="h-4 w-4" />
            AI Dynamic Scheme
            {stats.pendingSuggestions > 0 && (
              <Badge variant="secondary" className="ml-1 bg-purple-100 text-purple-700">
                {stats.pendingSuggestions}
              </Badge>
            )}
          </TabsTrigger>
          <TabsTrigger value="policy" className="flex items-center gap-2">
            <Settings className="h-4 w-4" />
            Policy Settings
          </TabsTrigger>
          <TabsTrigger value="otherFreeProducts" className="flex items-center gap-2">
            <Gift className="h-4 w-4" />
            Other Free Products
          </TabsTrigger>
        </TabsList>

        {/* Manual Schemes Tab */}
        <TabsContent value="manual" className="mt-4">
      <Card>
        <CardHeader>
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
              <CardTitle className="flex items-center gap-2">
                <Gift className="h-5 w-5" />
                Schemes & Offers
              </CardTitle>
              <CardDescription>
                Manage promotional schemes, discounts, and special offers
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Dialog open={isSchemeDialogOpen} onOpenChange={(open) => {
                setIsSchemeDialogOpen(open);
                if (!open) {
                  setApplicabilityRules([]);
                }
              }}>
                <DialogTrigger asChild>
                  <Button onClick={() => {
                    setSchemeForm(initialSchemeForm);
                    // A new scheme has nothing to protect, so it opens ready.
                    setEditUnlocked(true);
                    setApplicabilityRules([]);
                    fetchProducts(); // Refresh products list including any new products/variants
                  }}>
                    <Plus className="h-4 w-4 mr-2" />
                    Add Scheme
                  </Button>
                </DialogTrigger>
                <DialogContent className="w-[calc(100vw-1.5rem)] max-w-[1200px] h-[92vh] max-h-[92vh] overflow-hidden flex flex-col p-0">
                  <DialogHeader className="px-6 pt-6 pb-4 border-b shrink-0">
                    <div className="flex items-start justify-between gap-3 flex-wrap">
                      <div className="min-w-0">
                        <DialogTitle>
                          {schemeForm.id
                            ? (editUnlocked ? 'Edit Scheme' : schemeForm.name || 'Scheme')
                            : 'Add New Scheme'}
                        </DialogTitle>
                        <DialogDescription>
                          {schemeForm.id
                            ? (editUnlocked
                                ? 'Changes are saved when you press Update'
                                : 'Viewing — press Edit to change anything')
                            : 'Create a new promotional scheme'}
                        </DialogDescription>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {schemeForm.id && (
                          <Button variant="outline" size="sm"
                            onClick={() => { setIsSchemeDialogOpen(false); navigate(`/scheme-analytics/${schemeForm.id}`); }}>
                            View analytics
                          </Button>
                        )}
                        {schemeForm.id && !editUnlocked && (
                          <Button size="sm" onClick={() => setEditUnlocked(true)}>
                            <Edit2 className="h-3.5 w-3.5 mr-1.5" /> Edit
                          </Button>
                        )}
                      </div>
                    </div>
                  </DialogHeader>
                  {/* A disabled fieldset, not pointer-events-none: that also
                      swallows the mouse wheel, so a locked scheme could not be
                      scrolled and anything below the fold was unreachable.
                      `disabled` turns off the controls and leaves scrolling
                      alone. min-w-0 because a fieldset will not shrink below
                      its content otherwise. */}
                  <fieldset
                    disabled={Boolean(schemeForm.id) && !editUnlocked}
                    className={cn('flex-1 min-h-0 min-w-0 overflow-hidden px-6 border-0 p-0 m-0',
                      schemeForm.id && !editUnlocked && 'opacity-[0.75]')}
                  >
                  {/* One page, not two tabs.
                      Configuration first, then who it is for: a scheme is
                      decided top to bottom, and splitting it meant creating
                      one without ever opening the half that says who gets
                      it -- which is how every scheme ended up global. */}
                  <ScrollArea className="h-full pr-4">
                    <div className="space-y-4 pb-2">

                        <SchemeFormFields
                          schemeForm={schemeForm}
                          setSchemeForm={setSchemeForm}
                          products={products}
                          categories={categories}
                          otherFreeProducts={otherFreeProducts}
                        />
                      
                      <div className="pt-2">
                        <div className="flex items-center gap-3 mb-3">
                          <MapPin className="h-4 w-4 text-muted-foreground shrink-0" />
                          <h2 className="text-base font-semibold">Who to target</h2>
                          <span className="h-px flex-1 bg-border" />
                        </div>

                        {/* Who the scheme is for, in one place.
                            The trade level used to float at the top of this
                            tab with no heading, so it read as a separate
                            question rather than the first half of "who". */}
                        <div className="grid gap-4 xl:grid-cols-2 items-start">
                        <section className="rounded-xl border bg-card/40 p-4 sm:p-5 xl:order-2">
                          <header className="mb-4">
                            <h3 className="text-sm font-semibold">Who this scheme is for</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              Which side of the trade earns it, and whether the
                              customer gets to see it.
                            </p>
                          </header>

                          {(() => {
                            /* Which levels the chosen targets can even reach.
                               A beat or a retailer never places a primary
                               order, so offering "Distributor buying" there
                               invites a scheme that can never fire. */
                            const levels = new Set(applicabilityRules.map((r: any) => r.level));
                            const targeted = schemeForm.applicability_type === 'targeted'
                                             && applicabilityRules.length > 0;
                            const secondaryOnly = targeted
                              && !levels.has('distributor')
                              && ['retailer','beat','territory','salesperson'].some((l) => levels.has(l));
                            const primaryPossible = !secondaryOnly;

                            // Keep the stored value honest with what is offered.
                            if (secondaryOnly && schemeForm.applies_to !== 'secondary') {
                              setTimeout(() => setSchemeForm((f: any) =>
                                f.applies_to === 'secondary' ? f : { ...f, applies_to: 'secondary' }), 0);
                            }

                            return (
                            <>
                            {secondaryOnly && (
                              <p className="mb-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/50">
                                You have targeted {Array.from(levels).join(', ')}, none of which
                                places a primary order — so this can only be earned when a
                                retailer buys. Add a distributor target to offer it on primary
                                orders too.
                              </p>
                            )}
                          <div className={cn('grid gap-3', primaryPossible ? 'sm:grid-cols-3' : 'sm:grid-cols-1')}>
                            {([
                              { v: 'primary', t: 'Distributor buying',
                                d: 'Earned on a primary order from the company' },
                              { v: 'secondary', t: 'Retailer buying',
                                d: 'Earned on a secondary order from the distributor' },
                              { v: 'both', t: 'Either',
                                d: 'Earned on both kinds of order' },
                            ] as const).filter((o) => primaryPossible || o.v === 'secondary').map((o) => {
                              const chosen = schemeForm.applies_to === o.v;
                              return (
                                <button
                                  key={o.v}
                                  type="button"
                                  onClick={() => setSchemeForm({ ...schemeForm, applies_to: o.v })}
                                  className={cn(
                                    'rounded-xl border p-3 text-left transition-colors',
                                    chosen
                                      ? 'border-primary border-2 bg-primary/5'
                                      : 'hover:bg-muted/50',
                                  )}
                                >
                                  <span className="block text-sm font-medium">{o.t}</span>
                                  <span className="block text-xs text-muted-foreground mt-0.5">
                                    {o.d}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                            </>
                            );
                          })()}

                          {/* Who this actually lands on, counted, in a
                              sentence. "Global" told you nothing about
                              whether that meant 284 shops, 4 distributors or
                              both. */}
                          {schemeForm.applicability_type && (
                            <div className="mt-4 rounded-lg border border-primary/30 bg-primary/5 p-3">
                              <p className="text-xs font-semibold mb-1">Who will get this</p>
                              <p className="text-sm">{reachSentence()}</p>
                              {/* Earning it and advertising it are separate
                                  decisions. Distributors always read the
                                  schemes that apply to them in the DMS
                                  portal; this flag only decides whether
                                  RETAILERS see it in the customer portal. */}
                              <p className={cn('mt-2 text-xs',
                                schemeForm.show_in_portal
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-muted-foreground')}>
                                {schemeForm.show_in_portal
                                  ? 'Retailers will also see it advertised in the customer portal.'
                                  : 'Retailers will earn it automatically but will not see it advertised '
                                    + 'in the customer portal — turn on “Show it to the customer” below '
                                    + 'to advertise it. Distributors see every scheme that applies to them '
                                    + 'in their own portal either way.'}
                              </p>
                              {catalogueGaps.length > 0 && (
                                <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
                                  <b>Except:</b>{' '}
                                  {catalogueGaps.map((g) =>
                                    `${g.distributor_name} (${g.products_missing} of ${g.products_total} products are not in "${g.price_book_name}")`
                                  ).join('; ')}. Their price book restricts the catalogue, so
                                  those products never reach their order screen and the scheme
                                  cannot fire for them.
                                </p>
                              )}
                            </div>
                          )}

                          {/* Moved out of Scheme Details: whether a customer
                              is shown the scheme belongs with who it is for,
                              not with what it gives. */}
                          <label className="mt-4 flex items-start justify-between gap-3 rounded-lg border p-3 cursor-pointer">
                            <span>
                              <span className="block text-sm font-medium">
                                Show it to the customer
                              </span>
                              <span className="block text-xs text-muted-foreground">
                                Shops see it on the Schemes tab of the portal and as a
                                hint in the cart. Off still applies the scheme — it is
                                simply not advertised.
                              </span>
                            </span>
                            <Switch
                              checked={!!schemeForm.show_in_portal}
                              onCheckedChange={(v) => setSchemeForm({ ...schemeForm, show_in_portal: v })}
                              aria-label="Show this scheme in the customer portal"
                            />
                          </label>
                        </section>

                        <section className="rounded-xl border bg-card/40 p-4 sm:p-5 xl:order-1 xl:col-span-2">
                          <header className="mb-4">
                            <h3 className="text-sm font-semibold">How widely it applies</h3>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              Everyone who qualifies, or only the territories, beats
                              and customers you pick below.
                            </p>
                          </header>
                        <SchemeApplicabilitySelector
                          applicabilityType={schemeForm.applicability_type}
                          setApplicabilityType={(type) => setSchemeForm({ ...schemeForm, applicability_type: type })}
                          applicabilityRules={applicabilityRules}
                          setApplicabilityRules={setApplicabilityRules}
                        />
                        </section>
                        </div>
                        
                        {/* Priority & Exclusion Group */}
                        <div className="mt-6 space-y-4 border-t pt-4">
                          <div className="grid grid-cols-2 gap-4">
                            <div>
                              <label className="text-sm font-medium">Priority</label>
                              <p className="text-xs text-muted-foreground mb-2">Higher = evaluated first</p>
                              <Input
                                type="number"
                                value={schemeForm.priority || ""}
                                onChange={(e) => setSchemeForm({ ...schemeForm, priority: parseInt(e.target.value) || 0 })}
                                min={0}
                                max={100}
                              />
                            </div>
                            <div>
                              <label className="text-sm font-medium">Exclusion Group</label>
                              <p className="text-xs text-muted-foreground mb-2">Mutually exclusive schemes</p>
                              <Input
                                value={schemeForm.exclusion_group}
                                onChange={(e) => setSchemeForm({ ...schemeForm, exclusion_group: e.target.value })}
                                placeholder="e.g., festival_offers"
                              />
                            </div>
                          </div>
                        </div>
                      
                      </div>
                    </div>
                  </ScrollArea>
                  </fieldset>
                  <DialogFooter className="px-6 py-4 border-t shrink-0">
                    <Button variant="outline" onClick={() => setIsSchemeDialogOpen(false)}>
                      {schemeForm.id && !editUnlocked ? 'Close' : 'Cancel'}
                    </Button>
                    {(!schemeForm.id || editUnlocked) && (
                      <Button onClick={handleSchemeSubmit}>
                        {schemeForm.id ? 'Update' : 'Create'}
                      </Button>
                    )}
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Filters Row */}
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="Search by name, description, or product..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-full md:w-[180px]">
                <SelectValue placeholder="Scheme Type" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Types</SelectItem>
                {schemeTypes.map(type => (
                  <SelectItem key={type} value={type}>
                    {type.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-full md:w-[150px]">
                <SelectValue placeholder="Status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Status</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="inactive">Inactive</SelectItem>
              </SelectContent>
            </Select>
            <Select value={sourceFilter} onValueChange={setSourceFilter}>
              <SelectTrigger className="w-full md:w-[150px]">
                <SelectValue placeholder="Source" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Sources</SelectItem>
                <SelectItem value="manual">Manual</SelectItem>
                <SelectItem value="ai">AI Suggested</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Bulk Actions */}
          {selectedSchemes.length > 0 && (
            <div className="flex items-center gap-3 p-3 bg-muted rounded-lg">
              <span className="text-sm font-medium">{selectedSchemes.length} selected</span>
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => handleBulkActivate(true)}
                disabled={bulkActionLoading}
              >
                Activate
              </Button>
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => handleBulkActivate(false)}
                disabled={bulkActionLoading}
              >
                Deactivate
              </Button>
              <Button 
                size="sm" 
                variant="ghost"
                onClick={() => setSelectedSchemes([])}
              >
                Clear
              </Button>
            </div>
          )}

          {/* Column filters and the exports, beside the type/status/source
              selects that were already here. */}
          <TableToolbar
            className="mb-3"
            showSearch={false}
            showFilter={false}
            children={
              <label className="flex items-center gap-2 rounded-md border bg-card px-3 h-10 shrink-0 cursor-pointer">
                <span className="text-sm whitespace-nowrap">Show inactive</span>
                <Switch
                  checked={showInactive}
                  onCheckedChange={setShowInactive}
                  aria-label="Include expired and switched-off schemes"
                />
                <Badge variant="secondary" className="text-[10px] tabular-nums">
                  {schemes.filter((x) => !isCurrentlyActive(x)).length}
                </Badge>
              </label>
            }
            columns={schemeColumns}
            rows={stq.view}
            search={stq.search}
            onSearch={stq.setSearch}
            filters={stq.filters}
            onFilter={stq.setFilter}
            onClearFilters={stq.clearFilters}
            activeFilterCount={stq.activeFilterCount}
            total={filteredSchemes.length}
            shown={stq.view.length}
            exportName="schemes"
            exportTitle="Schemes & offers"
          />

          {/* Schemes Table. Paginated rather than a 500px scroller, so a row
              near the bottom is reachable without hunting. */}
          <div className="rounded-md border overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="[&>th]:py-2.5 [&>th]:text-[11px] [&>th]:uppercase [&>th]:tracking-wide">
                  <TableHead className="w-[50px]">
                    <Checkbox
                      checked={selectedSchemes.length === filteredSchemes.length && filteredSchemes.length > 0}
                      onCheckedChange={handleSelectAll}
                    />
                  </TableHead>
                  {visibleSchemeColumns.map((c) => (
                    <TableHead key={c.key} className={cn('whitespace-nowrap',
                      c.key === 'name' && 'min-w-[170px]',
                      c.key === 'score' && 'min-w-[120px]',
                      c.key === 'audience' && 'min-w-[200px]',
                      c.key === 'products' && 'min-w-[160px]',
                      c.key === 'targeting' && 'min-w-[110px]',
                      c.key === 'offer' && 'min-w-[230px]')}>
                      {/* Sort and filter on the column itself: one Filter
                          button for the whole table hid which columns were
                          narrowed behind a count. */}
                      <span className="group/head flex items-center gap-0.5">
                        <SortableHead
                          label={c.header} sortKey={c.key} sort={stq.sort}
                          onToggle={stq.toggleSort} align={c.align ?? 'left'}
                        />
                        {c.filterable !== false && (
                          <ColumnFilterButton
                            column={c}
                            rows={filteredSchemes}
                            filter={stq.filters[c.key]}
                            onChange={(patch) => stq.setFilter(c.key, patch)}
                          />
                        )}
                      </span>
                    </TableHead>
                  ))}
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pageRows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={visibleSchemeColumns.length + 3}
                      className="text-center py-8 text-muted-foreground">
                      No scheme matches these filters.
                    </TableCell>
                  </TableRow>
                ) : (
                  pageRows.map((scheme) => (
                    <TableRow
                      key={scheme.id}
                      onClick={() => navigate(`/scheme-analytics/${scheme.id}`)}
                      className="cursor-pointer"
                      title="Open scheme analytics"
                    >
                      {/* Ticking a row or acting on it must not also navigate,
                          so those cells swallow the click. */}
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          checked={selectedSchemes.includes(scheme.id)}
                          onCheckedChange={(checked) => handleSelectScheme(scheme.id, !!checked)}
                        />
                      </TableCell>
                      <TableCell className="font-medium py-2 max-w-[220px]">
                        <div className="flex items-center gap-2 min-w-0">
                          {/* The name opens the analytics rather than the
                              editor: reading what a scheme is doing is the
                              common act, changing it is the rare one. */}
                          <span className="text-primary truncate" title={scheme.name}>
                            {scheme.name || <em className="text-muted-foreground">(unnamed)</em>}
                          </span>
                          {scheme.is_first_order_only && (
                            <Badge variant="outline" className="text-xs">First Order</Badge>
                          )}
                        </div>

                      </TableCell>
                      <TableCell className="py-2">
                        {(() => {
                          const sc = scores[scheme.id];
                          if (!sc) return <span className="text-xs text-muted-foreground">—</span>;
                          // The verdict is a tooltip, not a second line: it was
                          // wrapping to three and setting the row's height.
                          return (
                            <span
                              title={sc.verdict}
                              className={cn(
                                'inline-flex items-center justify-center rounded-full',
                                'h-7 min-w-[2.75rem] px-2 text-xs font-semibold tabular-nums',
                                sc.score >= 70 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400'
                                : sc.score >= 45 ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400'
                                : 'bg-destructive/10 text-destructive')}
                            >
                              {sc.score}
                            </span>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="max-w-[220px] py-2">
                        <span className="block text-xs text-muted-foreground truncate"
                          title={audienceOf(scheme)}>
                          {audienceOf(scheme)}
                        </span>
                      </TableCell>
                      <TableCell className="max-w-[180px] py-2">
                        <span className="block text-sm truncate"
                          title={getSchemeProductLabel(scheme, products)}>
                          {getSchemeProductLabel(scheme, products)}
                        </span>
                      </TableCell>
                      <TableCell className="py-2">
                        <Badge 
                          variant="outline" 
                          className={
                            (scheme as any).applicability_type === 'targeted' 
                              ? 'bg-blue-50 text-blue-700 border-blue-200' 
                              : 'bg-gray-50 text-gray-700 border-gray-200'
                          }
                        >
                          {(scheme as any).applicability_type === 'targeted' ? (
                            <><MapPin className="h-3 w-3 mr-1" />Targeted</>
                          ) : (
                            <><Globe className="h-3 w-3 mr-1" />Global</>
                          )}
                        </Badge>
                      </TableCell>
                      <TableCell className="py-2 max-w-[300px]">
                        <SchemeDetailsDisplay scheme={scheme} compact />
                      </TableCell>
                      <TableCell className="py-2">
                        {(() => {
                          const live = isCurrentlyActive(scheme);
                          const label = live ? 'Active' : scheme.is_active ? 'Expired' : 'Inactive';
                          return (
                            <span className={cn(
                              'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5',
                              'text-[11px] font-medium whitespace-nowrap',
                              live ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-400'
                                : label === 'Expired' ? 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-400'
                                : 'bg-muted text-muted-foreground')}>
                              <span className={cn('h-1.5 w-1.5 rounded-full',
                                live ? 'bg-emerald-500' : label === 'Expired' ? 'bg-amber-500' : 'bg-muted-foreground/50')} />
                              {label}
                            </span>
                          );
                        })()}
                      </TableCell>
                      <TableCell className="py-2 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <Button
                            variant="outline"
                            size="sm"
                            title="Edit this scheme"
                            onClick={() => openEditDialog(scheme)}
                          >
                            <Edit2 className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleDeleteScheme(scheme.id, scheme.name)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          <div className="flex flex-wrap items-center gap-2 mt-3">
            <span className="text-xs text-muted-foreground tabular-nums">
              {stq.view.length === 0
                ? 'Nothing to show'
                : `Showing ${(page - 1) * PAGE_SIZE + 1}–${Math.min(page * PAGE_SIZE, stq.view.length)} of ${stq.view.length}`}
              {stq.view.length !== schemes.length && ` (filtered from ${schemes.length})`}
            </span>
            <div className="ml-auto flex items-center gap-1">
              <Button variant="outline" size="sm" disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}>
                Previous
              </Button>
              <span className="px-2 text-xs text-muted-foreground tabular-nums">
                Page {page} of {pageCount}
              </span>
              <Button variant="outline" size="sm" disabled={page >= pageCount}
                onClick={() => setPage((p) => Math.min(pageCount, p + 1))}>
                Next
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
        </TabsContent>

        {/* AI Suggestions Tab */}
        <TabsContent value="ai" className="mt-4">
          <Card>
            <CardHeader>
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Bot className="h-5 w-5 text-purple-600" />
                    AI Dynamic Schemes
                  </CardTitle>
                  <CardDescription>
                    Review and approve AI-generated scheme recommendations
                  </CardDescription>
                </div>
                <Button 
                  onClick={triggerAnalysis} 
                  disabled={isAnalyzing}
                  className="bg-purple-600 hover:bg-purple-700"
                >
                  {isAnalyzing ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Analyzing...
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-4 w-4 mr-2" />
                      Analyze Now
                    </>
                  )}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              {aiLoading ? (
                <div className="flex items-center justify-center py-12">
                  <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
                </div>
              ) : aiSuggestions.length === 0 ? (
                <div className="text-center py-12">
                  <Bot className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium mb-2">No AI Dynamic Schemes Yet</h3>
                  <p className="text-muted-foreground mb-4">
                    Click "Analyze Now" to generate AI-powered scheme recommendations based on your business data.
                  </p>
                  <Button 
                    onClick={triggerAnalysis} 
                    disabled={isAnalyzing}
                    variant="outline"
                  >
                    <Sparkles className="h-4 w-4 mr-2" />
                    Generate Suggestions
                  </Button>
                </div>
              ) : (
                <div className="grid gap-4 md:grid-cols-2">
                  {aiSuggestions.map((suggestion) => (
                    <AISuggestionCard
                      key={suggestion.id}
                      suggestion={suggestion}
                      onPreview={() => {
                        setReviewingSuggestion(suggestion);
                        setReviewMode('preview');
                        setIsReviewOpen(true);
                      }}
                      onEdit={() => {
                        setReviewingSuggestion(suggestion);
                        setReviewMode('edit');
                        setIsReviewOpen(true);
                      }}
                      onApprove={() => {
                        approveSuggestion({ suggestion });
                      }}
                      onReject={() => {
                        setReviewingSuggestion(suggestion);
                        setReviewMode('preview');
                        setIsReviewOpen(true);
                      }}
                      isApproving={isApproving}
                    />
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Policy Settings Tab */}
        <TabsContent value="policy" className="mt-4">
          <Card>
            <CardHeader>
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Settings className="h-5 w-5" />
                  Scheme Policy Settings
                </CardTitle>
                <CardDescription>
                  Configure how schemes are applied and resolved for both Manual and AI Dynamic schemes
                </CardDescription>
              </div>
            </CardHeader>
            <CardContent>
              <SchemePolicyConfig inline />
            </CardContent>
          </Card>

          <OrderEditPolicyConfig />
        </TabsContent>

        {/* Other Free Products Tab */}
        <TabsContent value="otherFreeProducts" className="mt-4">
          <OtherFreeProductsManagement />
        </TabsContent>
      </Tabs>

      {/* AI Review Dialog */}
      <AISuggestionReview
        suggestion={reviewingSuggestion}
        open={isReviewOpen}
        onOpenChange={setIsReviewOpen}
        onApprove={(suggestion, modifications) => {
          approveSuggestion({ suggestion, modifications });
        }}
        onReject={(suggestionId, reason) => {
          rejectSuggestion({ suggestionId, reason });
        }}
        mode={reviewMode}
        isApproving={isApproving}
        isRejecting={isRejecting}
      />

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={deleteConfirm.open} onOpenChange={(open) => setDeleteConfirm({ ...deleteConfirm, open })}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete Scheme</AlertDialogTitle>
            <AlertDialogDescription>
              Are you sure you want to delete "{deleteConfirm.name}"? This action will move the scheme to the recycle bin.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={executeDeleteScheme}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
};
