import { useMemo, useState } from 'react';
import { CheckCircle2, FolderPlus, FolderTree, Layers, Pencil, Plus, Power, SlidersHorizontal, Tag } from 'lucide-react';
import type { Category, ProductFieldDefinition, Subcategory } from '../../shared/types';
import { useAuth } from '../lib/auth';
import { useSnapshot } from '../lib/db';
import {
  createCategoryAction,
  createFieldDefAction,
  createSubcategoryAction,
  deleteCategoryAction,
  deleteFieldDefAction,
  deleteSubcategoryAction,
  updateCategoryAction,
  updateFieldDefAction,
  updateSubcategoryAction
} from '../lib/actions';
import { useToast } from '../components/toast';
import { Alert, Badge, Button, Card, ConfirmDialog, EmptyState, Input, Modal, PageHeader, SearchInput, Select, Tabs, Textarea, Toggle, cx } from '../components/ui';

type TabKey = 'categories' | 'subcategories' | 'fields';

const TYPE_LABELS: Record<string, string> = { text: 'Text', number: 'Number', select: 'Choose from a list', boolean: 'Yes / No' };

export default function CategoriesPage() {
  const { snapshot } = useSnapshot();
  const { hasPerm } = useAuth();
  const toast = useToast();
  const canFields = hasPerm('fields.manage');

  const [tab, setTab] = useState<TabKey>('categories');
  const [search, setSearch] = useState('');

  // Category modal state
  const [catOpen, setCatOpen] = useState(false);
  const [editCat, setEditCat] = useState<Category | null>(null);
  const [catName, setCatName] = useState('');
  const [catDesc, setCatDesc] = useState('');
  const [catError, setCatError] = useState<string | null>(null);
  const [catSaving, setCatSaving] = useState(false);
  const [catDeactivate, setCatDeactivate] = useState<Category | null>(null);

  // Subcategory modal state
  const [subOpen, setSubOpen] = useState(false);
  const [editSub, setEditSub] = useState<Subcategory | null>(null);
  const [subCategoryId, setSubCategoryId] = useState('');
  const [subName, setSubName] = useState('');
  const [subDesc, setSubDesc] = useState('');
  const [subError, setSubError] = useState<string | null>(null);
  const [subSaving, setSubSaving] = useState(false);
  const [subDeactivate, setSubDeactivate] = useState<Subcategory | null>(null);

  // Field modal state
  const [fieldOpen, setFieldOpen] = useState(false);
  const [editField, setEditField] = useState<ProductFieldDefinition | null>(null);
  const [fName, setFName] = useState('');
  const [fKey, setFKey] = useState('');
  const [fType, setFType] = useState<'text' | 'number' | 'select' | 'boolean'>('text');
  const [fOptions, setFOptions] = useState('');
  const [fCategory, setFCategory] = useState('');
  const [fRequired, setFRequired] = useState(false);
  const [fActive, setFActive] = useState(true);
  const [fSort, setFSort] = useState('0');
  const [fError, setFError] = useState<string | null>(null);
  const [fSaving, setFSaving] = useState(false);
  const [fieldDelete, setFieldDelete] = useState<ProductFieldDefinition | null>(null);

  const categories = useMemo(() => [...(snapshot?.categories ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name)), [snapshot]);
  const catMap = useMemo(() => new Map((snapshot?.categories ?? []).map((c) => [c.id, c])), [snapshot]);
  const subcategories = useMemo(
    () =>
      [...(snapshot?.subcategories ?? [])].sort((a, b) => {
        const ca = catMap.get(a.category_id)?.name ?? '';
        const cb = catMap.get(b.category_id)?.name ?? '';
        return ca.localeCompare(cb) || a.name.localeCompare(b.name);
      }),
    [snapshot, catMap]
  );
  const fields = useMemo(() => [...(snapshot?.field_definitions ?? [])].sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.sort_order - b.sort_order || a.name.localeCompare(b.name)), [snapshot]);

  const productCount = (categoryId: string, subcategoryId?: string) =>
    (snapshot?.products ?? []).filter((p) => (subcategoryId ? p.subcategory_id === subcategoryId : p.category_id === categoryId)).length;

  const term = search.trim().toLowerCase();
  const filteredCats = categories.filter((c) => !term || c.name.toLowerCase().includes(term) || (c.description ?? '').toLowerCase().includes(term));
  const filteredSubs = subcategories.filter((s) => !term || s.name.toLowerCase().includes(term) || (catMap.get(s.category_id)?.name ?? '').toLowerCase().includes(term));
  const filteredFields = fields.filter((f) => !term || f.name.toLowerCase().includes(term) || f.key.toLowerCase().includes(term));

  const activeCats = categories.filter((c) => c.is_active).sort((a, b) => a.name.localeCompare(b.name));

  // ------------------------------- Categories -------------------------------
  const openAddCategory = () => {
    setEditCat(null);
    setCatName('');
    setCatDesc('');
    setCatError(null);
    setCatOpen(true);
  };
  const openEditCategory = (c: Category) => {
    setEditCat(c);
    setCatName(c.name);
    setCatDesc(c.description ?? '');
    setCatError(null);
    setCatOpen(true);
  };
  const saveCategory = async () => {
    setCatError(null);
    const name = catName.trim();
    if (!name) return setCatError('Category name is required.');
    const dup = categories.find((c) => c.id !== editCat?.id && c.name.toLowerCase() === name.toLowerCase());
    if (dup) return setCatError(`A category named “${dup.name}” already exists.`);
    setCatSaving(true);
    try {
      if (editCat) {
        await updateCategoryAction(editCat, { name, description: catDesc.trim() || null });
        toast.success(`Category “${name}” updated.`);
      } else {
        await createCategoryAction({ name, description: catDesc.trim() || null });
        toast.success(`Category “${name}” added.`);
      }
      setCatOpen(false);
    } catch (err: any) {
      setCatError(err?.message || 'Could not save the category.');
    } finally {
      setCatSaving(false);
    }
  };
  const deactivateCategory = async () => {
    if (!catDeactivate) return;
    try {
      await deleteCategoryAction(catDeactivate);
      toast.success(`“${catDeactivate.name}” and its subcategories were deactivated.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not deactivate the category.');
    } finally {
      setCatDeactivate(null);
    }
  };
  const activateCategory = async (c: Category) => {
    try {
      await updateCategoryAction(c, { is_active: true });
      toast.success(`“${c.name}” is active again.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not activate the category.');
    }
  };

  // ------------------------------- Subcategories -------------------------------
  const openAddSub = (categoryId = '') => {
    setEditSub(null);
    setSubCategoryId(categoryId || activeCats[0]?.id || '');
    setSubName('');
    setSubDesc('');
    setSubError(null);
    setSubOpen(true);
  };
  const openEditSub = (s: Subcategory) => {
    setEditSub(s);
    setSubCategoryId(s.category_id);
    setSubName(s.name);
    setSubDesc(s.description ?? '');
    setSubError(null);
    setSubOpen(true);
  };
  const saveSub = async () => {
    setSubError(null);
    if (!subCategoryId) return setSubError('Choose the parent category.');
    const name = subName.trim();
    if (!name) return setSubError('Subcategory name is required.');
    const dup = subcategories.find((s) => s.id !== editSub?.id && s.category_id === subCategoryId && s.name.toLowerCase() === name.toLowerCase());
    if (dup) return setSubError(`“${dup.name}” already exists under this category.`);
    setSubSaving(true);
    try {
      if (editSub) {
        await updateSubcategoryAction(editSub, { category_id: subCategoryId, name, description: subDesc.trim() || null });
        toast.success(`Subcategory “${name}” updated.`);
      } else {
        await createSubcategoryAction({ category_id: subCategoryId, name, description: subDesc.trim() || null });
        toast.success(`Subcategory “${name}” added.`);
      }
      setSubOpen(false);
    } catch (err: any) {
      setSubError(err?.message || 'Could not save the subcategory.');
    } finally {
      setSubSaving(false);
    }
  };
  const deactivateSub = async () => {
    if (!subDeactivate) return;
    try {
      await deleteSubcategoryAction(subDeactivate);
      toast.success(`Subcategory “${subDeactivate.name}” was deactivated.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not deactivate the subcategory.');
    } finally {
      setSubDeactivate(null);
    }
  };
  const activateSub = async (s: Subcategory) => {
    try {
      await updateSubcategoryAction(s, { is_active: true });
      toast.success(`“${s.name}” is active again.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not activate the subcategory.');
    }
  };

  // ------------------------------- Custom fields -------------------------------
  const openAddField = () => {
    setEditField(null);
    setFName('');
    setFKey('');
    setFType('text');
    setFOptions('');
    setFCategory('');
    setFRequired(false);
    setFActive(true);
    setFSort('0');
    setFError(null);
    setFieldOpen(true);
  };
  const openEditField = (f: ProductFieldDefinition) => {
    setEditField(f);
    setFName(f.name);
    setFKey(f.key);
    setFType(f.data_type);
    setFOptions((f.options ?? []).join(', '));
    setFCategory(f.applies_to_category_id ?? '');
    setFRequired(!!f.required);
    setFActive(!!f.is_active);
    setFSort(String(f.sort_order ?? 0));
    setFError(null);
    setFieldOpen(true);
  };
  const saveField = async () => {
    setFError(null);
    const name = fName.trim();
    if (!name) return setFError('Field name is required.');
    const key = fKey.trim().toLowerCase();
    if (key && !/^[a-z][a-z0-9_]*$/.test(key)) return setFError('Field key must start with a letter and use only lowercase letters, digits and underscores (e.g. battery_life).');
    const options = fType === 'select' ? Array.from(new Set(fOptions.split(',').map((s) => s.trim()).filter(Boolean))) : [];
    if (fType === 'select' && options.length === 0) return setFError('Add at least one option for a “choose from list” field, separated by commas.');
    const sort = Number.isFinite(Number(fSort)) ? Math.trunc(Number(fSort)) : 0;
    if (editField && key && key !== editField.key) {
      // Do not allow renaming the key of an existing field: product values are stored by key.
      return setFError('The field key cannot be changed after it is created. You can change the display name instead.');
    }
    setFSaving(true);
    try {
      if (editField) {
        await updateFieldDefAction(editField, {
          name,
          data_type: fType,
          options,
          applies_to_category_id: fCategory || null,
          required: fRequired,
          sort_order: sort
        });
        if (fActive !== editField.is_active) await updateFieldDefAction(editField, { is_active: fActive });
        toast.success(`Field “${name}” updated.`);
      } else {
        await createFieldDefAction({ name, key: key || undefined, data_type: fType, options, applies_to_category_id: fCategory || null, required: fRequired, sort_order: sort });
        toast.success(`Field “${name}” added. Products will show it when the category matches.`);
      }
      setFieldOpen(false);
    } catch (err: any) {
      setFError(err?.message || 'Could not save the custom field.');
    } finally {
      setFSaving(false);
    }
  };
  const doDeleteField = async () => {
    if (!fieldDelete) return;
    try {
      await deleteFieldDefAction(fieldDelete);
      toast.success(`Field “${fieldDelete.name}” was deactivated. Existing product values are kept.`);
    } catch (err: any) {
      toast.error(err?.message || 'Could not deactivate the field.');
    } finally {
      setFieldDelete(null);
    }
  };

  if (!snapshot) return null;

  return (
    <div>
      <PageHeader
        title="Categories & Product Setup"
        subtitle="Organise products into categories and subcategories. The owner can also define extra product fields without changing code."
        actions={
          <>
            {tab === 'categories' ? (
              <Button onClick={openAddCategory} icon={<FolderPlus className="h-4 w-4" />}>
                Add category
              </Button>
            ) : null}
            {tab === 'subcategories' ? (
              <Button onClick={() => openAddSub()} icon={<Plus className="h-4 w-4" />} disabled={activeCats.length === 0}>
                Add subcategory
              </Button>
            ) : null}
            {tab === 'fields' && canFields ? (
              <Button onClick={openAddField} icon={<Plus className="h-4 w-4" />}>
                Add custom field
              </Button>
            ) : null}
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onChange={(v) => {
            setTab(v);
            setSearch('');
          }}
          tabs={[
            { value: 'categories', label: 'Categories', count: categories.filter((c) => c.is_active).length },
            { value: 'subcategories', label: 'Subcategories', count: subcategories.filter((s) => s.is_active).length },
            ...(canFields ? [{ value: 'fields' as TabKey, label: 'Custom product fields', count: fields.filter((f) => f.is_active).length }] : [])
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder={tab === 'categories' ? 'Search categories…' : tab === 'subcategories' ? 'Search subcategories…' : 'Search custom fields…'} className="w-full sm:w-72" />
      </div>

      {tab === 'categories' ? (
        filteredCats.length === 0 ? (
          <Card>
            <EmptyState icon={<FolderTree className="h-6 w-6" />} title={categories.length === 0 ? 'No categories yet' : 'No categories match your search'} description="Categories group products at the POS and in reports. Each category can have subcategories." action={<Button onClick={openAddCategory} icon={<Plus className="h-4 w-4" />}>Add category</Button>} />
          </Card>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {filteredCats.map((c) => {
              const subs = subcategories.filter((s) => s.category_id === c.id);
              const activeSubs = subs.filter((s) => s.is_active).length;
              return (
                <Card key={c.id} className={cx('flex flex-col', !c.is_active && 'bg-ink-50/70 opacity-80')}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className={cx('flex h-11 w-11 shrink-0 items-center justify-center rounded-xl', c.is_active ? 'bg-brand-50 text-brand-600' : 'bg-ink-100 text-ink-400')}>
                        <Tag className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="truncate text-[15px] font-extrabold text-ink-900">{c.name}</h3>
                        <p className="mt-0.5 text-xs leading-relaxed text-ink-500">{c.description || 'No description'}</p>
                      </div>
                    </div>
                    <Badge tone={c.is_active ? 'green' : 'gray'}>{c.is_active ? 'Active' : 'Inactive'}</Badge>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2 text-xs">
                    <span className="rounded-lg bg-ink-100 px-2.5 py-1 font-semibold text-ink-700">{productCount(c.id)} product(s)</span>
                    <span className="rounded-lg bg-ink-100 px-2.5 py-1 font-semibold text-ink-700">{activeSubs} active · {subs.length} subcategor{subs.length === 1 ? 'y' : 'ies'}</span>
                  </div>
                  <div className="mt-4 flex flex-wrap gap-2 border-t border-ink-100 pt-3">
                    <Button size="sm" variant="outline" onClick={() => openEditCategory(c)} icon={<Pencil className="h-3.5 w-3.5" />}>
                      Edit
                    </Button>
                    {c.is_active ? (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => openAddSub(c.id)} icon={<Plus className="h-3.5 w-3.5" />}>
                          Add subcategory
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setCatDeactivate(c)} icon={<Power className="h-3.5 w-3.5" />} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                          Deactivate
                        </Button>
                      </>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => void activateCategory(c)} icon={<Power className="h-3.5 w-3.5" />}>
                        Activate
                      </Button>
                    )}
                  </div>
                </Card>
              );
            })}
          </div>
        )
      ) : null}

      {tab === 'subcategories' ? (
        <Card padding={false} className="overflow-hidden">
          {filteredSubs.length === 0 ? (
            <EmptyState
              icon={<Layers className="h-6 w-6" />}
              title={subcategories.length === 0 ? 'No subcategories yet' : 'No subcategories match your search'}
              description="Subcategories are optional. They help organise products inside a category, for example “Smartphones”, “Accessories”, “Cables”."
              action={
                activeCats.length > 0 ? (
                  <Button onClick={() => openAddSub()} icon={<Plus className="h-4 w-4" />}>
                    Add subcategory
                  </Button>
                ) : (
                  <p className="text-xs text-ink-500">Add an active category first.</p>
                )
              }
            />
          ) : (
            <div className="scroll-area overflow-x-auto">
              <table className="table-base min-w-[760px]">
                <thead>
                  <tr>
                    <th>Subcategory</th>
                    <th>Parent category</th>
                    <th className="!text-right">Products</th>
                    <th>Status</th>
                    <th className="!text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSubs.map((s) => {
                    const parent = catMap.get(s.category_id);
                    return (
                      <tr key={s.id} className={cx(!s.is_active && 'opacity-60')}>
                        <td>
                          <p className="font-bold text-ink-900">{s.name}</p>
                          {s.description ? <p className="mt-0.5 text-[11px] text-ink-500">{s.description}</p> : null}
                        </td>
                        <td>{parent?.name ?? <span className="text-ink-400">Unknown category</span>}</td>
                        <td className="text-right font-semibold tabular-nums">{productCount(s.category_id, s.id)}</td>
                        <td>
                          <Badge tone={s.is_active ? 'green' : 'gray'}>{s.is_active ? 'Active' : 'Inactive'}</Badge>
                        </td>
                        <td className="text-right">
                          <div className="inline-flex gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => openEditSub(s)} icon={<Pencil className="h-3.5 w-3.5" />}>
                              Edit
                            </Button>
                            {s.is_active ? (
                              <Button size="sm" variant="ghost" onClick={() => setSubDeactivate(s)} icon={<Power className="h-3.5 w-3.5" />} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                                Deactivate
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => void activateSub(s)} icon={<Power className="h-3.5 w-3.5" />}>
                                Activate
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}

      {tab === 'fields' && canFields ? (
        <>
          <Alert tone="info" title="What are custom product fields?">
            Extra details for products, such as “Battery capacity”, “Colour” or “Network type”. Each field can apply to all categories or to one category. Values are filled in on the product form and stored with the product, including on offline devices.
          </Alert>
          <Card padding={false} className="mt-4 overflow-hidden">
            {filteredFields.length === 0 ? (
              <EmptyState icon={<SlidersHorizontal className="h-6 w-6" />} title={fields.length === 0 ? 'No custom fields yet' : 'No custom fields match your search'} description="Create a field once and it appears on every product form that matches its category." action={<Button onClick={openAddField} icon={<Plus className="h-4 w-4" />}>Add custom field</Button>} />
            ) : (
              <div className="scroll-area overflow-x-auto">
                <table className="table-base min-w-[860px]">
                  <thead>
                    <tr>
                      <th>Field</th>
                      <th>Key</th>
                      <th>Type</th>
                      <th>Options</th>
                      <th>Applies to</th>
                      <th>Required</th>
                      <th>Status</th>
                      <th className="!text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredFields.map((f) => (
                      <tr key={f.id} className={cx(!f.is_active && 'opacity-60')}>
                        <td className="font-bold text-ink-900">{f.name}</td>
                        <td><code className="rounded-md bg-ink-100 px-1.5 py-0.5 text-xs text-ink-700">{f.key}</code></td>
                        <td>{TYPE_LABELS[f.data_type] ?? f.data_type}</td>
                        <td className="max-w-[220px] text-xs text-ink-600">{(f.options ?? []).length ? f.options.join(', ') : '—'}</td>
                        <td>{f.applies_to_category_id ? catMap.get(f.applies_to_category_id)?.name ?? 'Unknown category' : 'All categories'}</td>
                        <td>{f.required ? <Badge tone="blue">Required</Badge> : <span className="text-ink-400">Optional</span>}</td>
                        <td>
                          <Badge tone={f.is_active ? 'green' : 'gray'}>{f.is_active ? 'Active' : 'Inactive'}</Badge>
                        </td>
                        <td className="text-right">
                          <div className="inline-flex gap-1.5">
                            <Button size="sm" variant="outline" onClick={() => openEditField(f)} icon={<Pencil className="h-3.5 w-3.5" />}>
                              Edit
                            </Button>
                            {f.is_active ? (
                              <Button size="sm" variant="ghost" onClick={() => setFieldDelete(f)} icon={<Power className="h-3.5 w-3.5" />} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                                Deactivate
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" onClick={() => void updateFieldDefAction(f, { is_active: true }).then(() => toast.success(`Field “${f.name}” is active again.`)).catch((e) => toast.error(e?.message || 'Could not activate the field.'))} icon={<Power className="h-3.5 w-3.5" />}>
                                Activate
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      ) : null}

      {/* Category modal */}
      <Modal
        open={catOpen}
        onClose={() => setCatOpen(false)}
        title={editCat ? 'Edit category' : 'Add category'}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setCatOpen(false)} disabled={catSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveCategory()} loading={catSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editCat ? 'Save changes' : 'Add category'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {catError ? <Alert tone="error">{catError}</Alert> : null}
          <Input label="Category name" value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="e.g. Phone Accessories" required autoFocus />
          <Textarea label="Description (optional)" value={catDesc} onChange={(e) => setCatDesc(e.target.value)} placeholder="What belongs in this category?" />
          {editCat ? <p className="text-xs text-ink-500">Renaming a category keeps all products linked to it. Deactivating hides it from new selections but history is kept.</p> : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!catDeactivate}
        onClose={() => setCatDeactivate(null)}
        onConfirm={deactivateCategory}
        title="Deactivate this category?"
        confirmLabel="Deactivate category"
        message={
          <div className="space-y-2">
            <p>
              <strong>{catDeactivate?.name}</strong> will be hidden from category pickers. Its subcategories will also be deactivated.
            </p>
            <p>Existing products, sales and reports keep their history. You can activate the category again at any time.</p>
          </div>
        }
      />

      {/* Subcategory modal */}
      <Modal
        open={subOpen}
        onClose={() => setSubOpen(false)}
        title={editSub ? 'Edit subcategory' : 'Add subcategory'}
        size="md"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setSubOpen(false)} disabled={subSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveSub()} loading={subSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editSub ? 'Save changes' : 'Add subcategory'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {subError ? <Alert tone="error">{subError}</Alert> : null}
          <Select label="Parent category" value={subCategoryId} onChange={(e) => setSubCategoryId(e.target.value)} required>
            <option value="">Choose a category</option>
            {categories.filter((c) => c.is_active || c.id === editSub?.category_id).map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
                {!c.is_active ? ' (inactive)' : ''}
              </option>
            ))}
          </Select>
          <Input label="Subcategory name" value={subName} onChange={(e) => setSubName(e.target.value)} placeholder="e.g. Fast Chargers" required />
          <Textarea label="Description (optional)" value={subDesc} onChange={(e) => setSubDesc(e.target.value)} />
        </div>
      </Modal>

      <ConfirmDialog
        open={!!subDeactivate}
        onClose={() => setSubDeactivate(null)}
        onConfirm={deactivateSub}
        title="Deactivate this subcategory?"
        confirmLabel="Deactivate subcategory"
        message={
          <p>
            <strong>{subDeactivate?.name}</strong> will be hidden from product forms and filters. Products that use it keep their history. You can activate it again later.
          </p>
        }
      />

      {/* Custom field modal */}
      <Modal
        open={fieldOpen}
        onClose={() => setFieldOpen(false)}
        title={editField ? 'Edit custom field' : 'Add custom field'}
        subtitle="Custom fields appear on the product form for matching categories. They work offline like other product details."
        size="lg"
        closeOnBackdrop={false}
        footer={
          <>
            <Button variant="outline" onClick={() => setFieldOpen(false)} disabled={fSaving}>
              Cancel
            </Button>
            <Button onClick={() => void saveField()} loading={fSaving} icon={<CheckCircle2 className="h-4 w-4" />}>
              {editField ? 'Save changes' : 'Add custom field'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {fError ? <Alert tone="error">{fError}</Alert> : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Field name (shown to staff)" value={fName} onChange={(e) => setFName(e.target.value)} placeholder="e.g. Battery capacity" required autoFocus />
            <Input label="Field key" value={fKey} onChange={(e) => setFKey(e.target.value)} placeholder="Auto from name, e.g. battery_capacity" disabled={!!editField} hint={editField ? 'Keys cannot be changed once created.' : 'Lowercase letters, digits and underscores. Leave blank to generate from the name.'} />
            <Select label="Field type" value={fType} onChange={(e) => setFType(e.target.value as any)}>
              {Object.entries(TYPE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
            <Select label="Applies to" value={fCategory} onChange={(e) => setFCategory(e.target.value)}>
              <option value="">All categories</option>
              {activeCats.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name} only
                </option>
              ))}
            </Select>
            {fType === 'select' ? (
              <Input label="Options (separated by commas)" value={fOptions} onChange={(e) => setFOptions(e.target.value)} placeholder="e.g. Black, Blue, Silver" required className="sm:col-span-2" hint="Each option becomes a choice in a drop-down list." />
            ) : null}
            <Input label="Sort order" type="number" step="1" value={fSort} onChange={(e) => setFSort(e.target.value)} hint="Lower numbers appear first on the product form." />
          </div>
          <Toggle checked={fRequired} onChange={setFRequired} label="Required field" description="Staff must fill this in before saving a product in a matching category." />
          {editField ? <Toggle checked={fActive} onChange={setFActive} label="Active" description="Inactive fields are hidden from product forms. Values already saved on products are kept." /> : null}
        </div>
      </Modal>

      <ConfirmDialog
        open={!!fieldDelete}
        onClose={() => setFieldDelete(null)}
        onConfirm={doDeleteField}
        title="Deactivate this custom field?"
        confirmLabel="Deactivate field"
        message={
          <p>
            <strong>{fieldDelete?.name}</strong> will be hidden from product forms. Values already saved on products stay in the database and reappear if you activate the field again.
          </p>
        }
      />
    </div>
  );
}
