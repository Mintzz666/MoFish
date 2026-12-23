// 布景素材：十三种造景各有一张真实的小样（由同一套 3D 造型现场画出来，不是另画的图标）。
// 点一下就拿到水里预览；选中某件时，同类款式也用这组小样切换。
import { DECOR_KINDS } from '../catalog.js';

/** 一格小样。thumbnails 里还没有图时先留空白的水色，画好后再补上。 */
function tile(doc, type, thumbnails) {
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'tile';
  button.dataset.decorType = type.id;
  const art = doc.createElement('span');
  art.className = 'tile-art';
  const name = doc.createElement('span');
  name.textContent = type.name;
  button.append(art, name);
  paint(button, thumbnails);
  return button;
}

function paint(button, thumbnails) {
  const src = thumbnails.get(button.dataset.decorType), art = button.firstElementChild;
  if (!src || art.firstElementChild) return;
  const image = button.ownerDocument.createElement('img');
  image.alt = '';
  image.draggable = false;
  image.src = src;
  art.append(image);
}

export function createDecorLibrary({ doc = document, onAdd, onSwitch }) {
  const $ = (id) => doc.getElementById(id);
  const library = $('decor-library'), types = $('decor-types'), kinds = [...doc.querySelectorAll('[data-decor-kind]')];
  const thumbnails = new Map();
  let kind = 'plant', typesKind = null;

  function fill(box, list, onPick) {
    box.replaceChildren(...list.map((type) => {
      const button = tile(doc, type, thumbnails);
      button.onclick = () => onPick(type.id);
      return button;
    }));
  }
  function setKind(next) {
    kind = next;
    for (const button of kinds) button.setAttribute('aria-pressed', String(button.dataset.decorKind === kind));
    fill(library, DECOR_KINDS[kind].types, (type) => onAdd(kind, type));
  }
  for (const button of kinds) button.onclick = () => { setKind(button.dataset.decorKind); api.refresh(state); };

  let state = { counts: {}, full: false, editable: true, selected: null };
  const api = {
    /** 素材小样画好了：{ typeId: dataURL }。 */
    setThumbnails(images) {
      for (const [id, src] of Object.entries(images)) thumbnails.set(id, src);
      for (const button of [...library.children, ...types.children]) paint(button, thumbnails);
    },
    get hasThumbnails() { return thumbnails.size > 0; },
    get kind() { return kind; },
    /** counts：每类已摆几件；selected：正在编辑的那一件（{ kind, type }）或 null。 */
    refresh(next) {
      state = next;
      const { counts, full, editable, selected } = state, meta = DECOR_KINDS[kind], used = counts[kind] || 0;
      if (!library.childElementCount) setKind(kind);
      for (const button of library.children) button.disabled = !editable || full || used >= meta.max;
      $('decor-counter').textContent = full ? '鱼缸里的造景已经摆满了，移走几件再添。' : used >= meta.max ? `${meta.name}已经摆满 ${meta.max} 件。` : `${meta.name} ${used} / ${meta.max}，点一下放进水里。`;
      if (!selected) return;
      if (typesKind !== selected.kind) {
        typesKind = selected.kind;
        fill(types, DECOR_KINDS[typesKind].types, (type) => onSwitch(type));
      }
      for (const button of types.children) {
        button.setAttribute('aria-pressed', String(button.dataset.decorType === selected.type));
        button.disabled = !editable;
      }
    },
    setKind
  };
  setKind(kind);
  return api;
}
