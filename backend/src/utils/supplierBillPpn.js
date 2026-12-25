function addedPpnFor(baseAmount) {
  return Math.round(baseAmount * 11 / 100);
}

module.exports = { addedPpnFor };
