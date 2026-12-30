// Shared formatting for the main window and the quick switcher.
(() => {
  function formatDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return 'now';
    const mins = Math.round(ms / 60000);
    if (mins < 1) return '<1m';
    if (mins < 60) return `${mins}m`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    if (hours < 24) return rem ? `${hours}h ${rem}m` : `${hours}h`;
    const days = Math.floor(hours / 24);
    const h = hours % 24;
    return h ? `${days}d ${h}h` : `${days}d`;
  }

  /** "1h 12m" until an ISO time, or '' when unknown / past. */
  function until(iso) {
    if (!iso) return '';
    const ms = Date.parse(iso) - Date.now();
    return ms > 0 ? formatDuration(ms) : '';
  }

  /** Room left before the tighter limit, or null. */
  function headroom(usage) {
    if (!usage) return null;
    const five = typeof usage.fiveHour === 'number' ? usage.fiveHour : null;
    const seven = typeof usage.sevenDay === 'number' ? usage.sevenDay : null;
    if (five === null && seven === null) return null;
    return Math.min(five === null ? 100 : 100 - five, seven === null ? 100 : 100 - seven);
  }

  function isExpired(p) {
    return !!p && (p.Health === 'expired' || p.Health === 'needs-login');
  }

  window.CSFormat = { formatDuration, until, headroom, isExpired };
})();
