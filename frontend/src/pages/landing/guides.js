// One entry per public route. Used by React Router, prerender and the sitemap.
export const guides = [
  {
    slug: "pengangkutan-medan",
    label: "Pengangkutan di Medan",
    title: "Jasa pengangkutan di Medan",
    intro: "CV. Mitra Setia melayani pengiriman dari Medan ke Mandailing Natal. Siapkan lokasi gudang, jenis barang, dan waktu barang siap dimuat untuk memesan truk.",
    image: "fleet-lineup",
    sections: [
      ["Di mana truk harus masuk?", "Kirim pin gerbang tempat truk melapor. Jika kantor dan gudang berada di alamat berbeda, cantumkan nama gudang dan nomor petugas yang mengatur antrean muat."],
      ["Kapan barang siap diambil?", "Bedakan jam gudang buka dengan jam barang siap dimuat. Beri tahu kami jika pengemudi perlu membawa nomor pesanan atau mendaftar sebelum masuk."],
      ["Bagaimana jika ada beberapa pesanan?", "Pisahkan jumlah barang menurut nomor pesanan dan penerima. Contohnya, jika dua pesanan pupuk berangkat dari gudang yang sama, tulis jumlah karung masing-masing agar mudah dicocokkan saat serah terima."],
    ],
  },
  {
    slug: "pengangkutan-mandailing-natal",
    label: "Medan ke Mandailing Natal",
    title: "Pengangkutan dari Medan ke Mandailing Natal (Madina)",
    intro: "Kirim pupuk, cangkang kelapa sawit, atau material curah ke Mandailing Natal bersama CV. Mitra Setia. Kami menyesuaikan rencana perjalanan dengan lokasi dan jam penerimaan barang.",
    image: "svc-cangkang",
    sections: [
      ["Tentukan titik bongkar di Madina", "Sertakan kecamatan, desa, nama lokasi, dan pin tujuan. Jika pintu masuk kebun atau proyek jauh dari titik bongkar, kirim kedua pin beserta petunjuk dari gerbang."],
      ["Cek akses terakhir menuju penerima", "Tanyakan kepada penerima apakah ada batas kendaraan di jembatan, jalan sempit, atau perubahan akses saat hujan. Foto jalan masuk membantu tim menilai rute sebelum truk berangkat."],
      ["Kapan muatan bisa diterima?", "Beri tahu kami batas jam masuk dan siapa yang akan menerima barang. Jika penerima hanya bisa membongkar satu truk dalam satu waktu, sampaikan saat meminta jadwal agar kedatangan dapat diatur."],
    ],
  },
  {
    slug: "pengangkutan-pupuk",
    label: "Pengangkutan pupuk",
    title: "Jasa pengangkutan pupuk ke Mandailing Natal",
    intro: "Hitung berat pupuk dalam karung sebelum meminta tarif pengiriman dari Medan ke Madina. Sertakan jumlah karung per pesanan dan cara bongkar di tujuan.",
    image: "svc-pupuk",
    sections: [
      ["Dari jumlah karung ke tonase", "Kalikan jumlah karung dengan berat bersih per karung, lalu bagi 1.000 untuk mendapatkan ton. Contohnya, 400 karung pupuk seberat 50 kg per karung berarti 20 ton pupuk."],
      ["Jika ukuran karung berbeda", "Hitung setiap ukuran secara terpisah. Misalnya, 100 karung isi 25 kg dan 200 karung isi 50 kg menghasilkan 2,5 ton ditambah 10 ton, atau 12,5 ton. Cantumkan berat palet secara terpisah bila digunakan."],
      ["Koordinasi di gudang dan tujuan", "Sampaikan apakah karung disusun lepas atau di atas palet, siapa yang menyiapkan tenaga bongkar, dan apakah penerima perlu memeriksa jumlah karung per nomor pesanan."],
    ],
  },
  {
    slug: "pengangkutan-cangkang",
    label: "Cangkang kelapa sawit",
    title: "Pengangkutan cangkang kelapa sawit",
    intro: "CV. Mitra Setia mengangkut cangkang sawit curah untuk kebutuhan bahan bakar biomassa dari Medan ke Mandailing Natal. Diskusikan tonase dan lokasi penumpukan dengan tim kami.",
    image: "svc-cangkang",
    sections: [
      ["Bagaimana cangkang dimuat?", "Sebutkan lokasi tumpukan, alat muat yang tersedia, dan jam operasionalnya. Bila satu alat melayani beberapa kendaraan, beri tahu kami cara pengaturan antreannya."],
      ["Berat mana yang dicatat?", "Jika ada jembatan timbang di asal dan tujuan, sepakati dulu hasil penimbangan yang digunakan untuk serah terima. Cocokkan nomor polisi dan tanggal pada setiap tiket timbang."],
      ["Pengiriman untuk pasokan berkala", "Cantumkan kebutuhan per periode dan jumlah yang bisa diterima dalam sehari. Misalnya, untuk kebutuhan mingguan, beri tahu kami hari penerimaan dan kapan tempat penumpukan bisa digunakan kembali."],
    ],
  },
  {
    slug: "pengangkutan-material-curah",
    label: "Ambang dan material curah",
    title: "Pengangkutan ambang dan material curah",
    intro: "Rencanakan pengiriman material dari Medan ke lokasi proyek di Mandailing Natal. Mulai dari jenis material, satuan pesanan, dan urutan titik penurunan.",
    image: "svc-material",
    sections: [
      ["Pesanan dalam ton atau meter kubik?", "Ton menunjukkan berat, sedangkan meter kubik menunjukkan volume. Jika pemasok hanya memberikan volume, kirim angka tersebut beserta jenis material. Konversi ke ton membutuhkan data massa jenis dari pemasok."],
      ["Pisahkan kebutuhan per tahap", "Jika proyek menerima material secara bertahap, tulis kebutuhan setiap tahap dan tanggal siap terima. Cantumkan stok yang sudah tersedia di titik muat agar jadwal dapat disesuaikan."],
      ["Tandai lokasi penurunan", "Untuk proyek dengan beberapa area kerja, minta penanggung jawab menandai area penerimaan setiap jenis material. Sertakan nama pengawas yang dapat mengarahkan pengemudi di lokasi."],
    ],
  },
  {
    slug: "tarif-pengangkutan-medan-madina",
    label: "Tarif pengiriman",
    title: "Tarif pengangkutan Medan ke Madina",
    intro: "Minta penawaran ongkos angkut dari CV. Mitra Setia berdasarkan titik muat dan bongkar, jenis muatan, jumlah barang, serta jadwal pengiriman.",
    image: "fleet-side",
    sections: [
      ["Apa yang perlu dicantumkan?", "Kirim kedua alamat lengkap dan jumlah muatan beserta satuannya. Sebutkan juga batas jam penerimaan, kebutuhan alat muat, serta apakah seluruh barang sudah siap dikirim sekaligus."],
      ["Cara membandingkan penawaran", "Periksa apakah harga dihitung per ton atau per perjalanan. Untuk harga per ton, kalikan tarif dengan tonase yang disepakati. Untuk harga per perjalanan, pastikan jumlah perjalanan sudah dikonfirmasi."],
      ["Biaya apa saja yang termasuk?", "Tanyakan apakah penawaran mencakup tenaga muat dan bongkar, penimbangan, serta waktu tunggu. Sebelum memesan, pastikan masa berlaku harga dan jadwal yang tersedia."],
    ],
  },
  {
    slug: "akses-dump-truck",
    label: "Akses dump truck",
    title: "Cek akses dump truck di lokasi bongkar",
    intro: "Siapkan informasi jalan masuk dan area bongkar di Mandailing Natal sebelum memesan dump truck dari Medan. Gunakan daftar ini saat berkoordinasi dengan petugas lokasi.",
    image: "svc-material",
    sections: [
      ["Dari jalan utama ke gerbang", "Kirim foto bagian jalan yang paling sempit, tikungan menuju gerbang, dan papan pembatas kendaraan jika ada. Sertakan ukuran bukaan gerbang bila diketahui."],
      ["Dari gerbang ke area bongkar", "Jelaskan kondisi permukaan jalan, ruang putar, dan lokasi antre. Untuk material curah, beri tahu tim jika ada kabel, atap, atau penghalang lain di atas area penurunan."],
      ["Jika akses berubah", "Laporkan perubahan seperti penutupan jalan proyek atau jalan masuk yang tergenang. Kirim pin jalur alternatif yang disarankan pengelola untuk ditinjau tim sebelum keberangkatan."],
    ],
  },
  {
    slug: "dokumen-pengiriman",
    label: "Dokumen dan serah terima",
    title: "Dokumen pengiriman dan serah terima barang",
    intro: "Panduan pengirim dan penerima untuk mencocokkan surat jalan, jumlah barang, dan bukti penerimaan pada pengiriman Medan ke Mandailing Natal.",
    image: "about",
    sections: [
      ["Sebelum truk berangkat", "Cocokkan nama penerima, tujuan, nomor pesanan, dan rincian muatan pada surat jalan. Bila satu pesanan dibagi ke beberapa truk, catat jumlah yang dibawa setiap kendaraan."],
      ["Saat barang tiba", "Untuk pupuk kemasan, cocokkan jumlah karung dengan surat jalan. Untuk cangkang atau material curah yang ditimbang, cocokkan berat bersih dengan tiket timbang sesuai kesepakatan."],
      ["Jika ada selisih", "Catat jumlah aktual, kondisi barang, waktu, dan nomor kendaraan bersama penerima. Hubungi tim operasional dan simpan foto serta salinan dokumen agar selisih dapat ditelusuri ke perjalanan yang tepat."],
    ],
  },
];
