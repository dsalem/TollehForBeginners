import { useEffect, useRef } from "react";
import { pieces, tables, enableSounds, tableSound, type Preferences } from "../lib/tableSettings";

export default function TableSettings({ value, change, close }: {
  value: Preferences; change: (v: Preferences) => void; close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog className="paper table-settings" aria-labelledby="table-title" ref={dialog} onCancel={close}>
      <h2 id="table-title">Table settings</h2>
      <fieldset>
        <legend>Board</legend>
        <div className="table-options">
          {(Object.keys(tables) as (keyof typeof tables)[]).map((id) => {
            const t = tables[id];
            return <button key={id} aria-pressed={value.table === id} onClick={() => change({...value, table: id})}>
              <svg viewBox="0 0 96 42" width="100%" aria-hidden>
                <rect x="2" y="2" width="92" height="38" fill={t.felt} stroke={t.frame} strokeWidth="4" rx="4"/>
                {[0,1,2,3,4,5].map(i => <path key={i} transform={`translate(${6+14*i},0)`}
                  d={i % 2 ? "M0 4h14L7 33Z" : "M0 38h14L7 9Z"} fill={i % 2 ? t.dark : t.light} />)}
              </svg>{t.name}
            </button>;
          })}
        </div>
      </fieldset>
      <fieldset>
        <legend>Checkers</legend>
        <div className="table-options">
          {(Object.keys(pieces) as (keyof typeof pieces)[]).map((id) =>
            <button key={id} aria-pressed={value.pieces === id} onClick={() => change({...value, pieces: id})}>
              <span><i style={{background: pieces[id].WHITE}}/><i style={{background: pieces[id].BLACK}}/></span>
              {pieces[id].name}
            </button>)}
        </div>
      </fieldset>
      <label><input type="checkbox" checked={value.sound} onChange={e => {
        change({...value, sound: e.target.checked});
        if (e.target.checked) { enableSounds(); tableSound("land"); }
      }}/> Dice and checker sounds</label>
      <label><input type="checkbox" checked={value.risk} onChange={e => change({...value, risk: e.target.checked})}/>
        Show hit odds against the computer</label>
      <label><input type="checkbox" checked={value.pauseReview}
        onChange={event => change({ ...value, pauseReview: event.target.checked })} />
        Pause to review mistakes against the computer</label>
      <button className="primary" onClick={close}>Done</button>
    </dialog>
  );
}
