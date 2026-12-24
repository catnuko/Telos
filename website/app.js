const root = document.documentElement
const one = selector => document.querySelector(selector)
const all = selector => Array.from(document.querySelectorAll(selector))
const theme = one('#themeToggle')
const pages = all('[data-page]')
const shots = pages.map(page => page.dataset.page)
const dialog = one('dialog')
let current = 0

function save(key, value) {
  try { localStorage.setItem('telos-site-' + key, value) } catch {}
}

function updateLanguage() {
  const en = root.lang === 'en'
  document.title = en ? 'Telos · Open-source personal AI assistant' : 'Telos · 开源个人 AI 助手'
  for (const el of all('[data-label]')) {
    el.dataset.zhLabel ??= el.getAttribute('aria-label')
    el.setAttribute('aria-label', en ? el.dataset.label : el.dataset.zhLabel)
  }
  for (const link of all('[data-en-href]')) {
    link.dataset.zhHref ??= link.href
    link.href = en ? link.dataset.enHref : link.dataset.zhHref
  }
}
one('#langToggle').onclick = () => {
  root.lang = root.lang === 'en' ? 'zh-CN' : 'en'
  save('lang', root.lang === 'en' ? 'en' : 'zh')
  updateLanguage()
}
updateLanguage()

const shotPath = key => 'assets/' + key + '-' + root.dataset.theme + '.webp'
function updateTheme() {
  const dark = root.dataset.theme === 'dark'
  theme.setAttribute('aria-pressed', dark)
  one('meta[name="theme-color"]').content = dark ? '#02081a' : '#e5f1fe'
  for (const link of all('[data-shot]')) {
    link.href = shotPath(link.dataset.shot)
    const img = link.querySelector('img')
    if (img && img.src !== link.href) img.src = link.href
  }
}
theme.onclick = () => {
  root.dataset.theme = root.dataset.theme === 'light' ? 'dark' : 'light'
  save('theme', root.dataset.theme)
  updateTheme()
}
updateTheme()

// Keep each story, its full-size screenshot and the segmented control in sync.
function select(key) {
  for (const page of pages) page.open = page.dataset.page === key
  for (const frame of all('[data-frame]')) frame.hidden = frame.dataset.frame !== key
  for (const button of all('[data-for]')) button.setAttribute('aria-pressed', button.dataset.for === key)
}
for (const page of pages) {
  page.querySelector('summary').onclick = event => {
    event.preventDefault()
    select(page.dataset.page)
  }
}
for (const button of all('[data-for]')) button.onclick = () => select(button.dataset.for)
select('goals')

function showShot(index) {
  current = (index + shots.length) % shots.length
  const key = shots[current]
  const target = one('[data-for="' + key + '"]')
  const title = target.querySelector('[lang="' + root.lang + '"]').textContent
  one('#full').alt = 'Telos iOS · ' + title
  one('#full').src = shotPath(key)
  one('.caption').textContent = title + '  ·  ' + (current + 1) + ' / ' + shots.length
}
for (const link of all('[data-shot]')) {
  link.addEventListener('click', event => {
    if (!dialog.showModal || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    showShot(shots.indexOf(link.dataset.shot))
    dialog.showModal()
  })
}
one('#closeView').onclick = () => dialog.close()
one('#prev').onclick = () => showShot(current - 1)
one('#next').onclick = () => showShot(current + 1)
dialog.onclick = event => { if (event.target === dialog) dialog.close() }
dialog.onkeydown = event => {
  if (event.key === 'ArrowRight') showShot(current + 1)
  if (event.key === 'ArrowLeft') showShot(current - 1)
}

function swipe(element, move) {
  let start = null
  element.addEventListener('touchstart', event => {
    start = event.touches.length === 1 ? event.touches[0] : null
  }, {passive:true})
  element.addEventListener('touchend', event => {
    if (!start) return
    const dx = event.changedTouches[0].clientX - start.clientX
    const dy = event.changedTouches[0].clientY - start.clientY
    if (Math.abs(dx) > Math.max(45, Math.abs(dy) * 1.5)) move(dx < 0 ? 1 : -1)
    start = null
  }, {passive:true})
}
swipe(one('#full'), delta => showShot(current + delta))
swipe(one('.stage'), delta => {
  const index = pages.findIndex(page => page.open)
  select(shots[(index + delta + shots.length) % shots.length])
})

// The companion stays still until tapped. Load only the requested expression.
const moods = ['happy','thinking','talking','sleeping','idle']
let mood = 0
one('.companion').onclick = () => {
  const video = one('.companion video')
  video.src = 'assets/mascot/' + moods[mood] + '.mp4'
  video.play().catch(() => video.removeAttribute('src'))
  mood = (mood + 1) % moods.length
}
