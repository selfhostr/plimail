import { useState } from 'react';
import { Button, Link } from 'react-aria-components';
import k from '../help/ShortcutsHelp.module.css';
import { shortcutRows } from '../help/ShortcutsHelp.tsx';
import { t } from '../strings.ts';
import s from './Pages.module.css';
import { DOCS_URL, p } from './strings.ts';

function Question({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  const id = `faq-${q.length}-${q.charCodeAt(0)}-${q.charCodeAt(q.length - 2)}`;
  return (
    <div className={s.faq}>
      <h3 style={{ margin: 0 }}>
        <Button
          className={s.question}
          aria-expanded={open}
          aria-controls={id}
          onPress={() => setOpen((v) => !v)}
        >
          {q}
        </Button>
      </h3>
      {open && (
        <p id={id} className={s.answer}>
          {a}
        </p>
      )}
    </div>
  );
}

export function HelpPage() {
  return (
    <div className={s.scroll}>
      <div className={s.column}>
        <div>
          <h1 className={s.title}>{p.help.title}</h1>
          <p className={s.sub}>{p.help.sub}</p>
        </div>
        <section className={s.section} aria-labelledby="help-shortcuts">
          <h2 id="help-shortcuts" className={s.heading}>
            {p.help.shortcuts}
          </h2>
          {shortcutRows('all').map((g) => (
            <section key={g.title} aria-label={g.title} className={k.group}>
              <h3 className={k.groupTitle}>{g.title}</h3>
              <dl className={k.rows}>
                {g.rows.map((r) => (
                  <div key={r.id} className={k.row}>
                    <dt className={k.label}>{r.label}</dt>
                    <dd className={k.keys}>
                      {r.keys.map((seq, i) => (
                        <span key={seq.join('+')} className={k.alt}>
                          {i > 0 && <span className={k.or}>{t.help.or}</span>}
                          {seq.map((key) => (
                            <kbd key={key} className={k.kbd}>
                              {key}
                            </kbd>
                          ))}
                        </span>
                      ))}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </section>
        <section className={s.section} aria-labelledby="help-search">
          <h2 id="help-search" className={s.heading}>
            {p.help.search}
          </h2>
          <p className={s.hint}>{p.help.searchHint}</p>
          <dl className={s.ops}>
            {p.help.operators.map((o) => (
              <div key={o.op} className={s.op}>
                <dt className={s.opName}>
                  <code className={s.code}>{o.op}</code>
                </dt>
                <dd className={s.opText}>{o.text}</dd>
              </div>
            ))}
          </dl>
        </section>
        <section className={s.section} aria-labelledby="help-faq">
          <h2 id="help-faq" className={s.heading}>
            {p.help.faq}
          </h2>
          <div>
            {p.help.questions.map((x) => (
              <Question key={x.q} q={x.q} a={x.a} />
            ))}
          </div>
        </section>
        <section className={s.section} aria-labelledby="help-docs">
          <h2 id="help-docs" className={s.heading}>
            {p.help.docs}
          </h2>
          <p className={s.hint}>{p.help.docsHint}</p>
          <Link className={s.link} href={DOCS_URL} target="_blank" rel="noreferrer noopener">
            {p.help.docsLink}
          </Link>
        </section>
      </div>
    </div>
  );
}
