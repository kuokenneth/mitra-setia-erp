const openJobs = { where: { status: "OPEN" }, select: { id: true, title: true }, take: 2 };

function receiptMaintenance(truck, requested) {
  if (requested) return requested;
  const jobs = truck?.maintenances || [];
  if (jobs.length > 1) throw new Error(`Ada beberapa servis terbuka untuk ${truck.plateNumber}. Periksa servis sebelum menerima barang.`);
  return jobs[0] ?? null;
}

module.exports = { openJobs, receiptMaintenance };
