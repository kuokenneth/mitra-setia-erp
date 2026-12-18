import { useState } from "react";
import { guides } from "./landing/guides";
import { COMPANY, WA_CONSULT, waLink } from "./landing/content";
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

function MedanQuote() {
  function openWhatsApp(event) {
    event.preventDefault();
    const details = Array.from(new FormData(event.currentTarget), ([key, value]) => key + ": " + value.trim());
    window.location.assign(waLink(["Halo CV. Mitra Setia, mohon penawaran angkutan Medan ke Mandailing Natal.", ...details].join("\n")));
  }

  return (
    <section className="medan-quote" id="penawaran">
      <div>
        <h2>Minta tarif pengangkutan Medan ke Madina</h2>
        <p>Isi rincian muatan lalu periksa pesan di WhatsApp sebelum mengirim ke {COMPANY.whatsappDisplay}.</p>
      </div>
      <form onSubmit={openWhatsApp}>
        {[
          ["Muatan dan jumlah", "Contoh 400 karung pupuk @ 50 kg"],
          ["Lokasi muat di Medan", "Nama gudang atau alamat"],
          ["Tujuan di Mandailing Natal", "Desa dan kecamatan"],
          ["Rencana muat", "Tanggal dan jam atau masih fleksibel"],
        ].map(([name, placeholder]) => (
          <label key={name}>{name}
            <input name={name} placeholder={placeholder} required pattern=".*\S.*" maxLength={150} />
          </label>
        ))}
        <button type="submit" className="lp-btn lp-btn-accent">Lanjut ke WhatsApp ↗</button>
      </form>
    </section>
  );
}

export default function Guide({ guide }) {
  const { slug, title, intro, image, sections } = guide;
  const isMedan = slug === "pengangkutan-medan";
  return (
    <main className="lp guide">
      <article>
        <div className="lp-shell guide-hero">
          <div>
            <a className="lp-link" href="/">← CV. Mitra Setia</a>
            <h1>{title}</h1>
            <p>{intro}</p>
            <a className="lp-btn lp-btn-accent" href={isMedan ? "#penawaran" : waLink(`Halo CV. Mitra Setia, saya ingin bertanya tentang ${title}.`)}>{isMedan ? "Minta tarif ↓" : "Tanya via WhatsApp ↗"}</a>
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
            {isMedan ? <MedanQuote /> : <a className="lp-btn lp-btn-accent" href={WA_CONSULT}>Minta penawaran ↗</a>}
          </div>
        </div>
      </article>
      <GuideLinks current={slug} />
    </main>
  );
}
