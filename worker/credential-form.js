// Runs exclusively in Chromium's isolated world. No page labels, field values,
// selectors or paths are returned to Flutter. Bind consent to the actual nodes.
export function inspectCredentialForm(
  command,
  expected,
  values,
  allowScriptLogin = false,
) {
  const previous = globalThis.hamchiForm;
  const fields = [...document.querySelectorAll("input,textarea")].filter(
    (el) =>
      !el.matches(":disabled,[readonly],[inert] *,[hidden] *") &&
      el.getBoundingClientRect().width > 4 &&
      el.getBoundingClientRect().height > 4 &&
      el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
  );
  const secrets = [];
  for (const el of fields) {
    if (!["text", "password", "textarea", "search"].includes(el.type)) continue;
    const hint = [
      el.name,
      el.id,
      el.placeholder,
      el.getAttribute("aria-label"),
      ...Array.from(el.labels || [], (label) => label.textContent),
    ]
      .join(" ")
      .slice(0, 600);
    const token =
      /api[ _-]?key|access[ _-]?key|token|secret|bearer|api\s*키|토큰|비밀\s*키|인증\s*키|^\s*key\s*$/i.test(
        hint,
      );
    if (!token && el.type !== "password") continue;
    if (el.style.webkitTextSecurity !== "disc")
      el.style.setProperty("-webkit-text-security", "disc", "important");
    if (
      /one-time-code|new-password/.test(el.autocomplete) ||
      /otp|one.time|verification.code|인증\s*번호|일회용|복구\s*코드|새\s*비밀번호|확인용|confirm.password/i.test(
        hint,
      )
    )
      continue;
    secrets.push({ el, token });
  }
  if (secrets.length) globalThis.hamchiPrivate = true;
  const pick =
    secrets.find((x) => x.el === document.activeElement) ??
    (secrets.length === 1 ? secrets[0] : null);
  if (
    !pick ||
    location.protocol !== "https:" ||
    location.username ||
    location.password
  ) {
    delete globalThis.hamchiForm;
    return null;
  }
  const { el: secret, token } = pick;
  const form = secret.form;
  const group = fields.filter((el) => el.form === form);
  if (
    group.filter((el) => el.type === "password").length > 1 ||
    group.some((el) => el.autocomplete === "new-password")
  )
    return null;
  const candidates = group.filter(
    (el) =>
      ["email", "text", "tel"].includes(el.type) &&
      el !== secret &&
      !secrets.some((x) => x.el === el),
  );
  const user = token
    ? null
    : (candidates.find(
        (el) =>
          el.type === "email" ||
          /username|user.?id|email|account|login|아이디|이메일/i.test(
            [el.autocomplete, el.name, el.id, el.placeholder].join(" "),
          ),
      ) ?? (form && candidates.length === 1 ? candidates[0] : null));
  const kind = token ? "token" : user ? "login" : "password";
  const buttons = form
    ? [...form.elements].filter(
        (el) => el.type === "submit" && !el.matches(":disabled"),
      )
    : [];
  // Only an isolated connector job may use a JavaScript login button.
  // Interactive pages keep their original explicit form consent rules.
  if (
    allowScriptLogin &&
    !form &&
    user &&
    candidates.length === 1 &&
    !document.querySelector('input[autocomplete="one-time-code"]')
  ) {
    const container =
      secret.closest("section,main,[role=dialog]") ?? document.body;
    if (container.contains(user))
      buttons.push(
        ...[...container.querySelectorAll("button")].filter(
          (el) =>
            !el.form &&
            !el.disabled &&
            el.getBoundingClientRect().width > 0 &&
            !el.matches("[formaction],[formmethod],[formtarget]") &&
            /^(로그인|로그인하기|log\s*in|sign\s*in)$/i.test(
              el.textContent.trim(),
            ),
        ),
      );
  }
  const button = buttons.length === 1 ? buttons[0] : null;
  const caption = (button?.textContent || button?.value || "").trim();
  const action = form
    ? new URL(form.action || location.href, location.href)
    : null;
  // Do not put credentials into a URL or authorize a different destination.
  if (
    form &&
    (form.method !== "post" ||
      action.origin !== location.origin ||
      action.username ||
      action.password ||
      !["", "_self"].includes(form.target) ||
      document.querySelector("base[target]") ||
      buttons.some((el) =>
        el.matches("[formaction],[formmethod],[formtarget]"),
      ))
  )
    return null;
  const submit =
    !!button &&
    /^(로그인|로그인하기|인증|연결|log\s*in|sign\s*in|connect|authenticate)$/i.test(
      caption,
    );
  const signature = JSON.stringify([
    location.href,
    action?.href,
    kind,
    submit,
    caption,
    user?.name,
    secret.name,
    secret.type,
    secret.id,
  ]);
  const unchanged =
    previous &&
    previous.signature === signature &&
    previous.form === form &&
    previous.user === user &&
    previous.secret === secret &&
    previous.button === button;
  if (command === "scan") {
    if (!unchanged)
      globalThis.hamchiForm = {
        signature,
        form,
        user,
        secret,
        button,
        id: crypto.randomUUID(),
      };
    return {
      id: globalThis.hamchiForm.id,
      origin: location.origin,
      kind,
      submit,
    };
  }
  if (
    !unchanged ||
    previous.id !== expected.id ||
    location.origin !== expected.origin
  )
    return null;
  if (command === "check") return true;
  if (command !== "apply") return null;
  for (const el of [user, secret]) {
    if (!el) continue;
    if (
      !el.isConnected ||
      el.form !== form ||
      (el === secret && !token && el.type !== "password")
    )
      return null;
    el.value = el === user ? values.username : values.secret;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }
  if (
    !secret.isConnected ||
    secret.value !== values.secret ||
    (user && user.value !== values.username)
  )
    return null;
  if (!submit) return "filled";
  if (
    allowScriptLogin &&
    !form &&
    button.isConnected &&
    !button.form &&
    !button.disabled &&
    button.textContent.trim() === caption &&
    location.origin === expected.origin
  ) {
    button.click();
    return "submitted";
  }
  if (!form) return "filled";
  if (
    !form.isConnected ||
    form.method !== "post" ||
    form.action !== action.href ||
    !["", "_self"].includes(form.target) ||
    button.form !== form ||
    button.disabled ||
    button.matches("[formaction],[formmethod],[formtarget]") ||
    !form.checkValidity()
  )
    return "filled";
  HTMLFormElement.prototype.requestSubmit.call(form, button);
  return "submitted";
}

export class CredentialGate {
  constructor(page, vault) {
    this.page = page;
    this.vault = vault;
    this.pending = null;
    this.private = false;
  }

  evaluate(...args) {
    return this.page
      .mainFrame()
      .isolatedRealm()
      .evaluate(inspectCredentialForm, ...args);
  }

  async scan() {
    const url = new URL(this.page.url());
    if (
      url.protocol !== "https:" ||
      url.port ||
      !url.hostname.includes(".") ||
      /^(\d+\.){3}\d+$/.test(url.hostname)
    ) {
      this.pending = null;
      return null;
    }
    const info = await this.evaluate("scan");
    if (!info || info.origin !== url.origin) {
      if (
        !this.private &&
        (await this.page
          .mainFrame()
          .isolatedRealm()
          .evaluate(() => !!globalThis.hamchiPrivate))
      )
        this.private = true;
      this.pending = null;
      return null;
    }
    this.private = true;
    if (info.id === this.skipped) return null;
    if (info.id === this.pending?.id) return this.pending;
    const choices = (await this.vault.list())
      .filter(
        (item) =>
          item.origin === info.origin &&
          (info.kind === "login"
            ? item.kind === "login" && !item.identifierOnly
            : item.kind === "value" && item.purpose === info.kind),
      )
      .map(({ id, label }) => ({ id, label }));
    this.pending = { ...info, choices };
    return this.pending;
  }

  async answer(m) {
    const p = this.pending;
    if (
      !p ||
      p.id !== m.id ||
      p.origin !== m.origin ||
      !(await this.evaluate("check", p))
    )
      throw Error("stale");
    if (m.op === "dismissCredential") {
      this.skipped = p.id;
      this.pending = null;
      return "dismissed";
    }
    let id = m.saved;
    const login = p.kind === "login";
    if (id != null) {
      if (!p.choices.some((c) => c.id === id)) throw Error("selection");
    } else {
      if (
        typeof m.secret !== "string" ||
        !m.secret.length ||
        m.secret.length > 8192 ||
        (login &&
          (typeof m.username !== "string" ||
            !m.username.trim() ||
            m.username.length > 320))
      )
        throw Error("fields");
      const label =
        { login: "로그인", password: "비밀번호", token: "키 · 토큰" }[p.kind] +
        " · " +
        crypto.randomUUID().slice(0, 8);
      id = await this.vault.save(
        login ? "login" : "value",
        p.origin,
        label,
        login
          ? {
              username: m.username.trim(),
              secret: m.secret,
              endpoint: p.origin + "/",
            }
          : { purpose: p.kind, secret: m.secret },
      );
    }
    const item = await this.vault.read(id);
    if (
      item?.origin !== p.origin ||
      (login
        ? item.kind !== "login" || !item.value.secret
        : item.kind !== "value" || item.value?.purpose !== p.kind)
    )
      throw Error("selection");
    const state = await this.evaluate("apply", p, {
      username: item.value.username,
      secret: item.value.secret,
    });
    if (!state) throw Error("changed");
    this.pending = null;
    this.skipped = p.id;
    return state;
  }
}
