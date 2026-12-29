const parsedMinutes = parseFloat(process.env.CACHE_MINUTES);
const minutes = Number.isFinite(parsedMinutes) && parsedMinutes > 0 ? parsedMinutes : 60;
const time = minutes * 60 * 1000;
module.exports = time;