import type { Imprint } from "../db/imprint-model";
import "./imprint.css";

export function ImprintView({ imprint }: { imprint: Imprint }) {
  return (
    <article className="static-body imprint-body">
      {imprint.sections.map((section, index) => (
        <section className="static-contact imprint-contact" key={index}>
          <h2>{section.title}</h2>
          {section.description && <p>{section.description}</p>}
          <dl>
            {section.rows.map(({ label, value, phone, email, cells }, position) => {
              const number = phone && value.replace(/[^\d+]/g, "");
              return (
                <div key={position}>
                  <dt>{label}</dt>
                  <dd>
                    {number ? <a href={`tel:${number}`}>{value}</a> : value}
                    {value && email && <br />}
                    {email && <a href={`mailto:${email}`}>{email}</a>}
                  </dd>
                  {cells.map((cell, i) => <dd className="imprint-cell" key={i}><strong>{section.columns[i]}</strong>{cell}</dd>)}
                </div>
              );
            })}
          </dl>
        </section>
      ))}
    </article>
  );
}
