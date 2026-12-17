import { useState } from "react";
import { guides } from "./landing/guides";
import { WA_CONSULT, waLink } from "./landing/content";
import "./Landing.css";
import "./Guide.css";

export function GuideLinks({ current }) {
  return (
    <nav className="guide-links" aria-label="Panduan pengiriman">
      <div className="lp-shell">
        <h2>{current ? "Panduan lainnya" : "Layanan dan panduan pengiriman"}</h2>
        <div className="guide-grid">
          {guides.filter(item => item.slug !== current).map(item =>
            <a key={item.slug} href={`/${item.slug}/`}>{item.label}<span aria-hidden="true">↗</span></a>
          )}
        </div>
      </div>
    </nav>
  );
}

function Calculator() {
  const [bags, setBags] = useState("");
  const [weight, setWeight] = useState("50");
  const kg = Number(bags) * Number(weight);
  const valid = Number.isSafeInteger(Number(bags)) && Number(bags) > 0 && Number(weight) > 0 && Number.isFinite(kg);
  const format = value => value.toLocaleString("id-ID", { maximumFractionDigits: 6 });
  return (
    <div className="guide-calc">
      <label>Jumlah karung<input type="number" min="1" placeholder="400" value={bags} onChange={e => setBags(e.target.value)} /></label>
      <label>Kg per karung<input type="number" min="0.001" step="any" value={weight} onChange={e => setWeight(e.target.value)} /></label>
      <output>{valid ? `${format(kg)} kg · ${format(kg / 1000)} ton` : "Isi jumlah karung utuh dan berat positif."}</output>
    </div>
  );
}

export default function Guide({ guide }) {
  const { slug, title, intro, image, sections } = guide;
  return (
    <main className="lp guide">
      <article>
        <div className="lp-shell guide-hero">
          <div>
            <a className="lp-link" href="/">← CV. Mitra Setia</a>
            <h1>{title}</h1>
            <p>{intro}</p>
            <a className="lp-btn lp-btn-accent" href={waLink(`Halo CV. Mitra Setia, saya ingin bertanya tentang ${title}.`)}>Tanya via WhatsApp ↗</a>
          </div>
          <img src={`/landing/${image}.webp`} alt="" />
        </div>
        <div className="guide-body">
          <div className="lp-shell">
            {sections.map(([heading, text], index) =>
              <section key={heading}>
                <h2>{heading}</h2>
                <div>
                  <p>{text}</p>
                  {slug === "pengangkutan-pupuk" && index === 0 && <Calculator />}
                </div>
              </section>
            )}
            <a className="lp-btn lp-btn-accent" href={WA_CONSULT}>Minta penawaran ↗</a>
          </div>
        </div>
      </article>
      <GuideLinks current={slug} />
    </main>
  );
}
