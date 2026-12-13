import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Archive, ArchiveRestore, Pencil, Plus, Save, Waves } from 'lucide-react';
import { ActionMenu, Button, Card, Empty, Field, LoadError, Loading, Notice, ResponsiveList, useToast } from '../components/ui';
import { DemoTag } from '../components/Status';
import { api, useResource } from '../lib/api';
import { fmtDate } from '../lib/format';

export const EMPTY_POND = { name: '', location: '', setup: 'Earthen pond', stocked_at: '', stocked_count: '' };

export function cleanPondPayload(p) {
  return {
    name: p.name,
    location: p.location,
    setup: p.setup,
    stocked_at: p.stocked_at || null,
    stocked_count: p.stocked_count === '' || p.stocked_count == null ? null : Number(p.stocked_count),
  };
}

export function PondForm({ initial, onSave, onCancel, busy }) {
  const [p, setP] = useState(initial);
  const set = (k) => (e) => setP({ ...p, [k]: e.target.value });
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); onSave(p); }}>
      <div className="form-grid two">
        <Field label="Pond name" htmlFor="pn"><input id="pn" className="input" value={p.name} onChange={set('name')} required /></Field>
        <Field label="Location / site" htmlFor="pl"><input id="pl" className="input" value={p.location || ''} onChange={set('location')} /></Field>
        <Field label="Culture setup" htmlFor="ps"><input id="ps" className="input" value={p.setup || ''} onChange={set('setup')} /></Field>
        <Field label="Stocking date" htmlFor="pd"><input id="pd" type="date" className="input" value={p.stocked_at || ''} onChange={set('stocked_at')} /></Field>
        <Field label="Stocked number of fish" htmlFor="pc"><input id="pc" type="number" min="0" className="input" value={p.stocked_count ?? ''} onChange={set('stocked_count')} /></Field>
      </div>
      <div className="row">
        <Button type="submit" className="primary" icon={Save} busy={busy}>Save pond</Button>
        {onCancel && <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>}
      </div>
    </form>
  );
}

export default function Ponds() {
  const { data, error, loading, reload } = useResource('/api/ponds?include_archived=true');
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [actError, setActError] = useState(null);
  const toast = useToast();

  if (loading && !data) return <Loading />;
  if (error) return <LoadError error={error} onRetry={reload} />;

  const run = async (key, fn, okMsg) => {
    setBusy(key);
    setActError(null);
    try {
      const r = await fn();
      if (okMsg) toast(okMsg);
      return r;
    } catch (e) {
      setActError(e.message);
      return undefined;
    } finally {
      setBusy(null);
    }
  };

  const save = async (p) => {
    const body = cleanPondPayload(p);
    const ok = await run('save', () => (p.id ? api.patch(`/api/ponds/${p.id}`, body) : api.post('/api/ponds', body)), 'Pond saved');
    if (ok) {
      setEditing(null);
      reload();
    }
  };

  const archive = async (p) => {
    await run(p.id, () => api.patch(`/api/ponds/${p.id}`, { archived: !p.archived }), p.archived ? 'Pond restored' : 'Pond archived');
    reload();
  };

  return (
    <div className="stack">
      <div className="page-head row-between wrap">
        <div>
          <span className="eyebrow">Ponds</span>
          <h1>Your ponds</h1>
          <p>Add ponds, update stocking details, or archive ponds you are no longer monitoring.</p>
        </div>
        {!editing && data.length > 0 && (
          <div className="page-actions">
            <Button className="primary" icon={Plus} onClick={() => setEditing(EMPTY_POND)}>Add pond</Button>
          </div>
        )}
      </div>

      {actError && <Notice kind="error">{actError}</Notice>}

      {editing && (
        <Card title={editing.id ? `Edit ${editing.name}` : 'Add pond'}>
          <PondForm key={editing.id ?? 'new'} initial={editing} onSave={save} onCancel={() => setEditing(null)} busy={busy === 'save'} />
        </Card>
      )}

      {data.length === 0 ? (
        <Empty
          icon={Waves}
          title="No ponds yet"
          action={!editing && <Button className="primary" icon={Plus} onClick={() => setEditing(EMPTY_POND)}>Add pond</Button>}
        >
          Add a pond with its stocking details to start scanning fish.
        </Empty>
      ) : (
        <Card flush>
          <ResponsiveList
            label="Ponds"
            items={data}
            getKey={(p) => p.id}
            renderTable={() => (
              <div className="table-wrap">
                <table className="data">
                  <thead><tr><th>Pond</th><th>Setup</th><th>Stocked</th><th className="num">Fish</th><th><span className="sr-only">Actions</span></th></tr></thead>
                  <tbody>
                    {data.map((p) => (
                      <tr key={p.id} className={p.archived ? 'muted' : ''}>
                        <td>
                          <Link to={`/ponds/${p.id}`}>{p.name}</Link>
                          {p.source === 'demo' && <DemoTag />}
                          {p.archived && <span className="tag">Archived</span>}
                        </td>
                        <td>{p.setup || '—'}</td>
                        <td>{fmtDate(p.stocked_at)}</td>
                        <td className="num">{p.stocked_count?.toLocaleString() ?? '—'}</td>
                        <td className="row gap-s">
                          <button type="button" className="btn sm" onClick={() => setEditing(p)}>Edit</button>
                          <button type="button" className="btn sm ghost" disabled={busy === p.id} onClick={() => archive(p)}>
                            <Archive size={14} aria-hidden="true" />{p.archived ? 'Restore' : 'Archive'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            renderCard={(p) => (
              <div className={`pond-row ${p.archived ? 'is-archived' : ''}`}>
                <div className="pond-row-main">
                  <Link to={`/ponds/${p.id}`} className="pond-row-link">{p.name}</Link>
                  <span className="subtle">
                    {[p.setup, p.stocked_at && `stocked ${fmtDate(p.stocked_at)}`,
                      p.stocked_count != null && `${p.stocked_count.toLocaleString()} fish`].filter(Boolean).join(' · ') || 'No stocking details'}
                  </span>
                  {(p.source === 'demo' || p.archived) && (
                    <span className="row gap-s">{p.source === 'demo' && <DemoTag />}{p.archived && <span className="tag">Archived</span>}</span>
                  )}
                </div>
                <ActionMenu label={`More for ${p.name}`} items={[
                  { label: 'Edit', icon: Pencil, onClick: () => setEditing(p) },
                  { label: p.archived ? 'Restore' : 'Archive', icon: p.archived ? ArchiveRestore : Archive, disabled: busy === p.id, onClick: () => archive(p) },
                ]} />
              </div>
            )}
          />
        </Card>
      )}
    </div>
  );
}
