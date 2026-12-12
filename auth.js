const $ = id => document.getElementById(id);

window.authAPI.init().then(info => {
    if (!info) return;
    $('title').textContent = `Sign in to ${info.site}`;
    $('sub').textContent = info.realm ? `${info.host} \u2014 "${info.realm}"` : info.host;
    if (!info.canRemember) $('rememberRow').style.display = 'none';
    $('user').focus();
});

$('form').addEventListener('submit', e => {
    e.preventDefault();
    window.authAPI.submit($('user').value, $('pass').value, $('remember').checked);
});
$('cancel').addEventListener('click', () => window.authAPI.cancel());
document.addEventListener('keydown', e => { if (e.key === 'Escape') window.authAPI.cancel(); });
