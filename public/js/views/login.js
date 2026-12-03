import { api } from '../api.js';
import { $, html } from '../ui.js';

export function render(root, { onSuccess }) {
  root.innerHTML = String(html`
    <div class="login-wrap">
      <form class="card login stack" id="login-form">
        <div>
          <h1>Exercise Video Studio</h1>
          <div class="muted">Введите пароль приложения</div>
        </div>
        <input type="password" name="password" placeholder="Пароль" autocomplete="current-password" required autofocus>
        <div class="err-text small hidden" id="login-err"></div>
        <button class="btn-primary" type="submit" style="width:100%;justify-content:center">Войти</button>
      </form>
    </div>`);
  const form = $('#login-form', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button');
    const err = $('#login-err', root);
    btn.disabled = true;
    err.classList.add('hidden');
    try {
      await api('/auth/login', { method: 'POST', body: { password: form.password.value } });
      onSuccess();
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
      form.password.select();
    } finally {
      btn.disabled = false;
    }
  });
}
