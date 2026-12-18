import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { CATEGORIES, RECIPES, SECTIONS, setCatalogBook } from '../data';
import { Icon } from '../components/Icon';
import { apiFetch } from '../lib/api';
import { resizeImageFile } from '../lib/imageResize';
import { MARMITA_CATS, isMarmita } from '../lib/marmitas';
import { MAIN_MIN_KCAL } from '../lib/planner';
import { updateRecipeImageOverride } from '../lib/recipeImages';
import { toast } from '../lib/toast';
import type { Recipe } from '../types';

/** Marmita cadastrada, como o servidor entrega ao Admin. */
interface AdminMarmita extends Recipe {
  hidden?: boolean;
  createdAt: string;
  updatedAt: string;
  imageUrl: string;
}

interface Form {
  title: string;
  cat: string;
  kcal: string;
  rende: string;
  timeMin: string;
  portion: string;
  items: string;
  steps: string;
  tip: string;
  months: string;
  how: string;
  reheat: string;
  hidden: boolean;
}

interface Photo {
  /** Foto já salva (ao editar). */
  saved: string;
  /** Link colado. */
  link: string;
  /** Foto nova escolhida no aparelho (já reduzida). */
  data: string;
  /** Tirar a foto que já estava salva. */
  remove: boolean;
}

const DEFAULT_CAT = 'almoco-para-congelar';

const emptyForm = (): Form => ({
  title: '',
  cat: DEFAULT_CAT,
  kcal: '',
  rende: '4',
  timeMin: '',
  portion: '',
  items: '',
  steps: '',
  tip: '',
  months: '3',
  how: '',
  reheat: '',
  hidden: false,
});

const emptyPhoto = (): Photo => ({ saved: '', link: '', data: '', remove: false });

/** Deixa o catálogo desta sessão igual ao do servidor, sem buscar tudo de novo. */
function patchLocalCatalog(item: AdminMarmita | null, id: string) {
  const rest = RECIPES.filter((r) => r.id !== id);
  if (item && !item.hidden) {
    const { hidden: _h, createdAt: _c, updatedAt: _u, imageUrl, ...recipe } = item;
    rest.push({ ...recipe, img: imageUrl ? item.id : null });
  }
  setCatalogBook({ sections: SECTIONS, cats: CATEGORIES, recipes: rest });
  updateRecipeImageOverride(id, item?.imageUrl || null);
}

function toForm(r: AdminMarmita): Form {
  return {
    title: r.title,
    cat: r.cat,
    kcal: String(r.kcal),
    rende: String(r.rende?.n ?? 1),
    timeMin: r.timeMin ? String(r.timeMin) : '',
    portion: r.portion ?? '',
    items: r.items.join('\n'),
    steps: r.steps.join('\n'),
    tip: r.tip ?? '',
    months: String(r.freeze?.months ?? 3),
    how: r.freeze?.how ?? '',
    reheat: r.freeze?.reheat ?? '',
    hidden: Boolean(r.hidden),
  };
}

/** O que o formulário vai fazer na tela "Marmitas da semana". */
function marmitasHint(f: Form): { ok: boolean; text: string } {
  const kcal = Number(f.kcal.replace(',', '.'));
  if (!(MARMITA_CATS as readonly string[]).includes(f.cat)) {
    return {
      ok: false,
      text: 'Esta categoria não entra no baralho "Marmitas da semana" (só pratos principais). A receita aparece normalmente em Receitas, na busca e no Planner.',
    };
  }
  if (Number.isFinite(kcal) && kcal > 0 && kcal < MAIN_MIN_KCAL) {
    return {
      ok: false,
      text: `Com menos de ${MAIN_MIN_KCAL} kcal por porção ela não é tratada como prato principal e fica fora do baralho "Marmitas da semana".`,
    };
  }
  const draft = {
    cat: f.cat,
    title: f.title,
    kcal: Number.isFinite(kcal) ? kcal : 0,
    basis: 'porção',
    freeze: { months: 3, verdict: 'ok', how: '', reheat: '', serve: 'reheat' },
  } as unknown as Recipe;
  return isMarmita(draft)
    ? { ok: true, text: 'Vai aparecer no baralho "Marmitas da semana".' }
    : { ok: false, text: 'Não vai aparecer no baralho "Marmitas da semana".' };
}

/**
 * Cadastro de marmitas novas: categoria, foto, calorias, ingredientes, preparo e congelamento.
 * As marmitas entram no catálogo igual às do livro (Receitas, busca, Planner, Freezer e Marmitas da semana).
 */
export function MarmitasPanel() {
  const [items, setItems] = useState<AdminMarmita[] | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(emptyForm);
  const [photo, setPhoto] = useState<Photo>(emptyPhoto);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState('');
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    try {
      const res = await apiFetch<{ recipes: AdminMarmita[] }>('/api/admin/custom-recipes');
      setItems(res.recipes ?? []);
      setLoadErr('');
    } catch (e) {
      setLoadErr(e instanceof Error ? e.message : 'Não foi possível carregar as marmitas.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));

  const otherCats = useMemo(
    () => CATEGORIES.filter((c) => !(MARMITA_CATS as readonly string[]).includes(c.id)),
    [],
  );
  const mainCats = useMemo(
    () =>
      (MARMITA_CATS as readonly string[])
        .map((id) => CATEGORIES.find((c) => c.id === id))
        .filter((c): c is (typeof CATEGORIES)[number] => Boolean(c)),
    [],
  );

  const hint = marmitasHint(form);
  const previewSrc = photo.data || photo.link.trim() || (photo.remove ? '' : photo.saved);

  const reset = () => {
    setEditingId(null);
    setForm(emptyForm());
    setPhoto(emptyPhoto());
    setErr('');
  };

  const startEdit = (r: AdminMarmita) => {
    setEditingId(r.id);
    setForm(toForm(r));
    setPhoto({ saved: r.imageUrl, link: '', data: '', remove: false });
    setErr('');
    setConfirmId(null);
    formRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setErr('');
    try {
      const data = await resizeImageFile(file);
      setPhoto((p) => ({ ...p, data, link: '', remove: false }));
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Não foi possível usar esta foto.');
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setErr('');
    setSaving(true);
    try {
      const body = {
        ...form,
        imageDataUrl: photo.data || undefined,
        imageUrl: photo.data ? undefined : photo.link.trim() || undefined,
        removeImage: photo.remove && !photo.data && !photo.link.trim() ? true : undefined,
      };
      const res = editingId
        ? await apiFetch<{ recipe: AdminMarmita }>(`/api/admin/custom-recipes/${editingId}`, {
            method: 'PUT',
            body: JSON.stringify(body),
          })
        : await apiFetch<{ recipe: AdminMarmita }>('/api/admin/custom-recipes', {
            method: 'POST',
            body: JSON.stringify(body),
          });
      patchLocalCatalog(res.recipe, res.recipe.id);
      toast(
        editingId
          ? `"${res.recipe.title}" atualizada!`
          : `"${res.recipe.title}" adicionada! Os membros veem no próximo acesso ao app.`,
      );
      reset();
      await load();
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : 'Não foi possível salvar a marmita.');
    } finally {
      setSaving(false);
    }
  };

  const toggleHidden = async (r: AdminMarmita) => {
    try {
      const res = await apiFetch<{ recipe: AdminMarmita }>(`/api/admin/custom-recipes/${r.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ hidden: !r.hidden }),
      });
      patchLocalCatalog(res.recipe, r.id);
      toast(res.recipe.hidden ? `"${r.title}" ficou oculta.` : `"${r.title}" voltou a aparecer.`);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível alterar.');
    }
  };

  const remove = async (r: AdminMarmita) => {
    try {
      await apiFetch(`/api/admin/custom-recipes/${r.id}`, { method: 'DELETE' });
      patchLocalCatalog(null, r.id);
      toast(`"${r.title}" excluída.`);
      if (editingId === r.id) reset();
      setConfirmId(null);
      await load();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'Não foi possível excluir.');
    }
  };

  return (
    <div className="stack">
      <section className="card pad-card stack" ref={formRef}>
        <h2>{editingId ? 'Editar marmita' : 'Adicionar marmita nova'}</h2>
        <p className="small">
          A marmita entra no catálogo como as do livro: aparece em <b>Receitas</b>, na busca, no{' '}
          <b>Planner</b>, no <b>Freezer</b> e, se for prato principal, no baralho das{' '}
          <b>Marmitas da semana</b>. Os membros veem no próximo acesso ao app.
        </p>

        <form className="form" onSubmit={submit}>
          <div className="field">
            <label htmlFor="mm-title">Nome da marmita</label>
            <input
              id="mm-title"
              type="text"
              placeholder="Ex.: Escondidinho de Carne Seca"
              value={form.title}
              maxLength={120}
              onChange={(e) => set('title', e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="mm-cat">Categoria</label>
            <select id="mm-cat" value={form.cat} onChange={(e) => set('cat', e.target.value)}>
              <optgroup label="Pratos principais (entram nas Marmitas da semana)">
                {mainCats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </optgroup>
              {SECTIONS.map((sec) => {
                const cats = otherCats.filter((c) => c.section === sec);
                return cats.length ? (
                  <optgroup key={sec} label={sec}>
                    {cats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null;
              })}
            </select>
            <p className={`hint ${hint.ok ? 'mm-ok' : ''}`} role="status">
              {hint.ok ? '✓ ' : ''}
              {hint.text}
            </p>
          </div>

          <div className="field-grid mm-grid3">
            <div className="field">
              <label htmlFor="mm-kcal">Calorias por porção (kcal)</label>
              <input
                id="mm-kcal"
                type="number"
                inputMode="numeric"
                min={1}
                max={3000}
                placeholder="Ex.: 420"
                value={form.kcal}
                onChange={(e) => set('kcal', e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="mm-rende">Rende quantas porções</label>
              <input
                id="mm-rende"
                type="number"
                inputMode="numeric"
                min={1}
                max={50}
                value={form.rende}
                onChange={(e) => set('rende', e.target.value)}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="mm-time">Tempo de preparo (min)</label>
              <input
                id="mm-time"
                type="number"
                inputMode="numeric"
                min={1}
                max={1440}
                placeholder="Ex.: 40"
                value={form.timeMin}
                onChange={(e) => set('timeMin', e.target.value)}
              />
            </div>
          </div>

          <div className="field">
            <label htmlFor="mm-portion">Tamanho da porção (opcional)</label>
            <input
              id="mm-portion"
              type="text"
              placeholder="Ex.: 1 pote de 350 g"
              value={form.portion}
              maxLength={80}
              onChange={(e) => set('portion', e.target.value)}
            />
          </div>

          <div className="field">
            <label htmlFor="mm-photo-link">Foto da marmita</label>
            <div className="field-row">
              <input
                id="mm-photo-link"
                type="text"
                placeholder="Cole um link https://… (opcional)"
                value={photo.link}
                onChange={(e) => setPhoto((p) => ({ ...p, link: e.target.value, data: '', remove: false }))}
              />
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="sr"
                aria-label="Escolher foto no aparelho"
                onChange={(e) => {
                  void onFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
              <button type="button" className="btn ghost" onClick={() => fileRef.current?.click()}>
                <Icon name="upload" size={16} /> Enviar foto
              </button>
            </div>
            <p className="hint">
              Foto na horizontal fica melhor no cartão. Fotos grandes do celular são reduzidas sozinhas.
            </p>
            {previewSrc && (
              <div className="mm-photo-prev">
                <img src={previewSrc} alt="Prévia da foto" className="preview-thumb" />
                <button
                  type="button"
                  className="btn sm ghost"
                  onClick={() => setPhoto((p) => ({ ...p, data: '', link: '', remove: Boolean(p.saved) }))}
                >
                  <Icon name="trash" size={15} /> Tirar foto
                </button>
              </div>
            )}
          </div>

          <div className="field">
            <label htmlFor="mm-items">Ingredientes (um por linha)</label>
            <textarea
              id="mm-items"
              rows={6}
              placeholder={'500 g de carne seca dessalgada\n1 kg de mandioca\n2 colheres (sopa) de manteiga'}
              value={form.items}
              onChange={(e) => set('items', e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="mm-steps">Modo de preparo (um passo por linha)</label>
            <textarea
              id="mm-steps"
              rows={6}
              placeholder={
                'Cozinhe a mandioca e amasse até virar purê.\nRefogue a carne desfiada com cebola.\nMonte em camadas e leve ao forno por 20 minutos.'
              }
              value={form.steps}
              onChange={(e) => set('steps', e.target.value)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor="mm-tip">Dica (opcional)</label>
            <textarea
              id="mm-tip"
              rows={2}
              placeholder="Ex.: Combina com arroz integral e salada."
              value={form.tip}
              maxLength={600}
              onChange={(e) => set('tip', e.target.value)}
            />
          </div>

          <fieldset className="field mm-freeze">
            <legend>Congelamento</legend>
            <div className="field">
              <label htmlFor="mm-months">Validade no freezer</label>
              <select id="mm-months" value={form.months} onChange={(e) => set('months', e.target.value)}>
                {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                  <option key={m} value={m}>
                    {m} {m === 1 ? 'mês' : 'meses'}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="mm-how">Como congelar (opcional)</label>
              <textarea
                id="mm-how"
                rows={2}
                placeholder="Se deixar vazio, usa: esfriar 30 minutos, dividir em potes e congelar com 2 cm livres no topo."
                value={form.how}
                maxLength={600}
                onChange={(e) => set('how', e.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="mm-reheat">Como reaquecer (opcional)</label>
              <textarea
                id="mm-reheat"
                rows={2}
                placeholder="Se deixar vazio, usa: descongelar na geladeira e aquecer em panela ou micro-ondas até ficar bem quente."
                value={form.reheat}
                maxLength={600}
                onChange={(e) => set('reheat', e.target.value)}
              />
            </div>
          </fieldset>

          <label className="check-inline">
            <input
              type="checkbox"
              checked={!form.hidden}
              onChange={(e) => set('hidden', !e.target.checked)}
            />
            <span>Visível para os membros</span>
          </label>

          {err && (
            <p className="form-err" role="alert">
              {err}
            </p>
          )}

          <div className="form-actions">
            <button type="submit" className="btn" disabled={saving}>
              <Icon name="check" size={17} />{' '}
              {saving ? 'Salvando…' : editingId ? 'Salvar alterações' : 'Adicionar marmita'}
            </button>
            {editingId && (
              <button type="button" className="btn ghost" onClick={reset}>
                Cancelar edição
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="card pad-card stack">
        <h2>Marmitas cadastradas{items ? ` (${items.length})` : ''}</h2>
        {loadErr && (
          <p className="form-err" role="alert">
            {loadErr}
          </p>
        )}
        {items === null && !loadErr && <p className="small">Carregando…</p>}
        {items && items.length === 0 && (
          <p className="small">Nenhuma marmita cadastrada ainda. Preencha o formulário acima para começar.</p>
        )}
        {items && items.length > 0 && (
          <div className="table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Marmita</th>
                  <th>Status</th>
                  <th>Ações</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => {
                  const catName = CATEGORIES.find((c) => c.id === r.cat)?.name ?? r.cat;
                  const inDeck = !r.hidden && isMarmita({ ...r, img: null });
                  return (
                    <tr key={r.id}>
                      <td>
                        <div className="prd-row-cell">
                          {r.imageUrl ? (
                            <img src={r.imageUrl} alt="" className="prd-mini" loading="lazy" />
                          ) : (
                            <span className="prd-mini mm-nophoto" aria-hidden="true" />
                          )}
                          <div>
                            <b>{r.title}</b>
                            <div className="small">
                              Nº {r.n} · {catName} · {r.kcal} kcal · rende {r.rende?.n ?? 1}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className={`pill ${r.hidden ? 'soon' : 'ok'}`}>
                          {r.hidden ? 'Oculta' : 'Visível'}
                        </span>
                        {inDeck && <span className="pill mm-deckpill">Marmitas da semana</span>}
                      </td>
                      <td>
                        <div className="table-actions">
                          <button type="button" className="btn sm ghost" onClick={() => startEdit(r)}>
                            <Icon name="edit" size={15} /> Editar
                          </button>
                          <button
                            type="button"
                            className="btn sm ghost"
                            onClick={() => void toggleHidden(r)}
                            aria-label={`${r.hidden ? 'Mostrar' : 'Ocultar'} ${r.title}`}
                          >
                            <Icon name="eye" size={15} /> {r.hidden ? 'Mostrar' : 'Ocultar'}
                          </button>
                          {confirmId === r.id ? (
                            <>
                              <button
                                type="button"
                                className="btn sm danger"
                                onClick={() => void remove(r)}
                                aria-label={`Confirmar exclusão de ${r.title}`}
                              >
                                Excluir de vez
                              </button>
                              <button
                                type="button"
                                className="btn sm ghost"
                                onClick={() => setConfirmId(null)}
                              >
                                Cancelar
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              className="btn sm ghost danger"
                              onClick={() => setConfirmId(r.id)}
                              aria-label={`Excluir ${r.title}`}
                            >
                              <Icon name="trash" size={15} />
                            </button>
                          )}
                        </div>
                        {confirmId === r.id && (
                          <p className="hint">
                            Quem já usou esta marmita no Planner deixa de vê-la. Para só esconder, use
                            Ocultar.
                          </p>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
