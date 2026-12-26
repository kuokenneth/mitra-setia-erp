import { COMPANY, waLink } from "./landing/content";
import "./PrivacyPolicy.css";

const contact = waLink("Halo CV. Mitra Setia, saya ingin mengajukan permintaan terkait data pribadi saya.");
const topics = [
  ["data", "Data yang kami proses"],
  ["tujuan", "Tujuan dan dasar pemrosesan"],
  ["whatsapp", "WhatsApp dan Mitra AI"],
  ["penerima", "Pihak yang menerima data"],
  ["penyimpanan", "Penyimpanan dan keamanan"],
  ["hak", "Hak dan penghapusan data"],
  ["kontak", "Kontak dan pembaruan"],
];

export default function PrivacyPolicy() {
  return (
    <div className="ms-privacy" id="atas">
      <header>
        <div className="privacy-wrap">
          <a className="privacy-brand" href="/"><img src="/logo3.png" alt="" width="42" height="42" />{COMPANY.name}</a>
          <a href="/">Kembali ke beranda</a>
        </div>
      </header>
      <main>
        <div className="privacy-hero">
          <div className="privacy-wrap">
            <small>Terakhir diperbarui <time dateTime="2026-12-26">26 Desember 2026</time></small>
            <h1>Kebijakan Privasi</h1>
            <p>CV. Mitra Setia mengelola data pribadi saat Anda mengunjungi situs kami, menggunakan layanan pengangkutan, mengakses portal ERP, atau berkomunikasi melalui WhatsApp dan Mitra AI.</p>
            <a href="#hak">Cara meminta akses atau penghapusan data ↓</a>
          </div>
        </div>
        <div className="privacy-wrap privacy-body">
          <nav aria-label="Daftar isi">
            <strong>Daftar isi</strong>
            {topics.map(([id, title]) => <a key={id} href={"#" + id}>{title}</a>)}
          </nav>
          <article>
            <section id="data">
              <h2>Data yang kami proses</h2>
              <p>Jenis data bergantung pada hubungan Anda dengan kami sebagai pengunjung, pelanggan, pemasok, pengemudi, atau karyawan.</p>
              <ul>
                <li><strong>Kontak dan akun.</strong> Nama, nomor telepon, alamat email, peran pengguna, serta riwayat akses dan aktivitas di portal.</li>
                <li><strong>Pengangkutan.</strong> Alamat muat dan bongkar, nomor kendaraan, pengemudi, lokasi GPS armada, jadwal perjalanan, surat jalan, foto, dan bukti pengiriman.</li>
                <li><strong>Transaksi.</strong> Tagihan, nominal, nama penerima, nomor rekening, bukti pembayaran, dan catatan pengeluaran.</li>
                <li><strong>Komunikasi.</strong> Nomor dan nama pengirim, isi pesan, lampiran, waktu pengiriman, ID pesan, status pengiriman, serta pertanyaan dan jawaban Mitra AI.</li>
                <li><strong>Informasi teknis.</strong> Alamat IP, jenis peramban, dan catatan permintaan ke server. Portal menggunakan cookie dan penyimpanan peramban untuk menjaga sesi masuk dan mengingat pengaturan.</li>
              </ul>
            </section>
            <section id="tujuan">
              <h2>Tujuan dan dasar pemrosesan</h2>
              <p>Kami menggunakan data untuk menjawab permintaan tarif, mengatur pengiriman, memantau armada, memverifikasi serah terima, mencatat pembayaran, dan menyampaikan pemberitahuan operasional.</p>
              <p>Kami juga menggunakan catatan aktivitas untuk mengamankan akun, menyelidiki kesalahan, dan memeriksa transaksi. Dasar pemrosesan bergantung pada tujuannya, termasuk pelaksanaan perjanjian atau permintaan sebelum perjanjian, kewajiban hukum, persetujuan, atau kepentingan sah dengan mempertimbangkan hak Anda.</p>
            </section>
            <section id="whatsapp">
              <h2>WhatsApp dan Mitra AI</h2>
              <p>Melalui WhatsApp Business Platform dari Meta, kami dapat mengirim notifikasi dan menerima pesan, balasan, serta lampiran yang Anda kirim ke layanan kami. Jika fitur draft pengeluaran diaktifkan, pesan dan foto dari pengirim yang terdaftar dapat digunakan untuk menyiapkan draft yang diperiksa petugas keuangan.</p>
              <p>Ketika pengguna yang berwenang bertanya kepada Mitra AI, pertanyaan, konteks percakapan, kutipan notifikasi, dan data ERP yang relevan dapat dikirim ke penyedia AI untuk menyusun jawaban. Jika pembacaan bukti otomatis diaktifkan, foto bukti juga dapat dikirim untuk mengekstrak rincian transaksi.</p>
              <p>Mitra AI menyimpan riwayat percakapan di ERP. Jawaban dapat keliru dan perlu diperiksa terhadap dokumen sumber. Fitur tanya jawab tidak menyetujui pembayaran atau mengubah transaksi.</p>
              <p><strong>Jangan kirim PIN, kata sandi, kode OTP, atau data rekening yang tidak diperlukan.</strong> Jika mengirim dokumen milik orang lain, pastikan Anda berwenang membagikannya.</p>
            </section>
            <section id="penerima">
              <h2>Pihak yang menerima data</h2>
              <p>Data dapat diakses oleh petugas yang berwenang dan dibagikan kepada pengemudi, pelanggan, penerima barang, pemasok, atau mitra pembayaran sesuai kebutuhan layanan. Kami juga dapat memberikan data kepada instansi berwenang jika diwajibkan oleh hukum.</p>
              <p>Kami menggunakan penyedia teknologi untuk menjalankan situs dan server (Netlify dan Render), menyimpan dokumen (Cloudflare), mengirim email (Resend), memproses pesan (Meta), menyediakan layanan AI (OpenAI), serta memantau armada dan menampilkan peta (GoLacak dan Google).</p>
              <p>Sebagian penyedia dapat memproses data di luar Indonesia. Pemrosesan lintas negara tunduk pada ketentuan pelindungan data yang berlaku. Saat Anda membuka layanan pihak ketiga, kebijakan privasi layanan tersebut juga dapat berlaku.</p>
            </section>
            <section id="penyimpanan">
              <h2>Penyimpanan dan keamanan</h2>
              <p>Kami membatasi akses berdasarkan akun dan peran pengguna. Sistem memeriksa keaslian pemberitahuan yang masuk dari Meta dan mencatat aktivitas tertentu untuk keperluan audit.</p>
              <p>Sistem menjadwalkan pembersihan catatan peristiwa GPS yang berusia lebih dari 7 hari dan catatan antrean serta konteks notifikasi WhatsApp AI yang berusia lebih dari 30 hari. Jangka waktu tersebut tidak berlaku untuk riwayat percakapan ERP, catatan perjalanan, draft, atau bukti transaksi yang disimpan terpisah.</p>
              <p>Data lainnya disimpan selama diperlukan untuk layanan, pembukuan, audit, kewajiban hukum, atau penyelesaian sengketa. Setelah kebutuhan tersebut berakhir, data dihapus atau dianonimkan sesuai ketentuan yang berlaku.</p>
            </section>
            <section id="hak">
              <h2>Hak dan penghapusan data</h2>
              <p>Anda dapat meminta informasi, akses atau salinan, perbaikan, pembatasan, penghentian pemrosesan, atau penghapusan data pribadi Anda. Anda juga dapat menarik persetujuan untuk pemrosesan yang didasarkan pada persetujuan dan menyampaikan keberatan atau pengaduan sesuai ketentuan yang berlaku.</p>
              <ol>
                <li>Hubungi kami melalui <a href={contact}>WhatsApp {COMPANY.whatsappDisplay}</a> dengan judul “Permintaan data pribadi”.</li>
                <li>Sebutkan nama, layanan yang digunakan, dan tindakan yang diminta. Untuk penghapusan, jelaskan data yang dimaksud, misalnya percakapan WhatsApp pada tanggal tertentu.</li>
                <li>Kami akan memverifikasi identitas atau kewenangan Anda sebelum memproses permintaan dan menyampaikan hasilnya melalui kontak yang telah diverifikasi.</li>
              </ol>
              <p>Jika ada data yang masih harus disimpan, misalnya catatan pembukuan atau bukti yang terkait sengketa, kami akan menjelaskan batasan dan alasannya. Menghapus chat di ponsel atau mengetik <code>/baru</code> tidak menghapus riwayat di ERP.</p>
            </section>
            <section id="kontak">
              <h2>Kontak dan pembaruan</h2>
              <p>Untuk pertanyaan atau keluhan tentang penggunaan data, hubungi {COMPANY.name} di {COMPANY.city}, Indonesia.</p>
              <a className="privacy-contact" href={contact}>WhatsApp {COMPANY.whatsappDisplay} ↗</a>
              <p>Jika kebijakan ini berubah, versi terbaru dan tanggal pembaruannya akan ditampilkan di halaman ini.</p>
            </section>
          </article>
        </div>
      </main>
      <footer><div className="privacy-wrap"><span>© {COMPANY.name}</span><a href="#atas">Kembali ke atas ↑</a></div></footer>
    </div>
  );
}
