// Cinderthrone — a 120-card roguelike deckbuilder.
// 8 heroes · 120 cards · 40 relics · branching map · boss intents.
import { CARDS, HEROES, RELICS, ENEMIES, EVENTS, SCHOOLS, POTIONS, potionByName, cardByName } from './data.js';

const app = document.getElementById('app');
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');

// ---------- seeded rng ----------
let seed = (parseInt(params.get('seed') || '0', 10) || (Math.random() * 1e9)) >>> 0;
function rng() { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
const ri = (a, b) => a + Math.floor(rng() * (b - a + 1));
const pick = arr => arr[Math.floor(rng() * arr.length)];
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---------- sound (tiny WebAudio blips, no assets) ----------
let audio = null, muted = false;
function beep(freq, dur = 0.09, type = 'triangle', vol = 0.05) {
  if (muted) return;
  try {
    audio = audio || new (window.AudioContext || window.webkitAudioContext)();
    const o = audio.createOscillator(), g = audio.createGain();
    o.type = type; o.frequency.value = freq;
    g.gain.setValueAtTime(vol, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + dur);
    o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + dur);
  } catch (e) { /* audio is optional */ }
}
const sfx = { card: () => beep(520, .08), hit: () => beep(160, .12, 'sawtooth', .06), block: () => beep(300, .1, 'square', .04),
  gold: () => { beep(880, .07); setTimeout(() => beep(1320, .09), 60); }, win: () => [523,659,784,1046].forEach((f,i)=>setTimeout(()=>beep(f,.16),i*110)),
  lose: () => [392,330,262,196].forEach((f,i)=>setTimeout(()=>beep(f,.2),i*140)) };

// ---------- run state ----------
let S = null;
function newRun(hero) {
  S = {
    screen: 'map', hero, hp: hero.hp + 6, maxhp: hero.hp + 6,
    gold: hero.id === 'gambler' ? 180 : 100,
    deck: hero.deck.map(name => ({ name, up: false })),
    relics: [], potions: [pick(POTIONS).name], floor: 0, map: genMap(), pos: null, done: new Set(),
    kills: 0, battles: 0, cardsPlayed: 0, goldEarned: 0, phoenixUsed: false,
    battle: null, reward: null, shop: null, event: null, log: [],
  };
  log(`<b>${hero.name}</b> climbs toward the Cinderthrone. ${hero.passive}`);
}
function score() { return S.floor * 100 + S.kills * 25 + S.gold + S.deck.length * 5 + S.relics.length * 40; }
function log(msg) { S.log.push(msg); if (S.log.length > 30) S.log.shift(); statusEl.textContent = msg.replace(/<[^>]+>/g, ''); }

// ---------- map ----------
const NODE_META = {
  battle: { glyph: '⚔', label: 'Battle' }, elite: { glyph: '♜', label: 'Elite' },
  shop: { glyph: '♦', label: 'Shop' }, rest: { glyph: '♨', label: 'Rest' },
  event: { glyph: '?', label: 'Event' }, boss: { glyph: '♚', label: 'BOSS' },
};
function genMap() {
  const floors = [];
  for (let f = 0; f < 10; f++) {
    const n = f === 0 ? 3 : ri(3, 4), nodes = [];
    for (let i = 0; i < n; i++) {
      let type = 'battle';
      if (f === 9) type = i % 2 ? 'rest' : 'shop';
      else if (f >= 2) { const r = rng(); type = r < .52 ? 'battle' : r < .66 ? 'event' : r < .78 ? 'shop' : r < .90 ? 'rest' : (f >= 3 ? 'elite' : 'battle'); }
      nodes.push({ id: `${f}-${i}`, floor: f, idx: i, type, links: [] });
    }
    floors.push(nodes);
  }
  floors.push([{ id: '10-0', floor: 10, idx: 0, type: 'boss', links: [] }]);
  for (let f = 0; f < 10; f++) for (const node of floors[f]) {
    const next = floors[f + 1];
    const center = Math.round(node.idx * (next.length - 1) / Math.max(1, floors[f].length - 1));
    node.links = [...new Set([center, Math.min(next.length - 1, center + (rng() < .5 ? 1 : -1))].filter(x => x >= 0))]
      .map(i => next[i].id);
  }
  return floors;
}
const nodeById = id => S.map.flat().find(n => n.id === id);
function availableNodes() {
  if (!S.pos) return S.map[0].map(n => n.id);
  return nodeById(S.pos).links;
}

// ---------- relics ----------
const relicByName = Object.fromEntries(RELICS.map(r => [r.name, r]));
function rfx(key) { return S.relics.reduce((sum, name) => sum + (relicByName[name].fx[key] || 0), 0); }
function gainRelic(name) {
  S.relics.push(name);
  const fx = relicByName[name].fx;
  if (fx.maxHp) { S.maxhp += fx.maxHp; S.hp += fx.maxHp; }
  if (fx.healPickup) S.hp = Math.min(S.maxhp, S.hp + fx.healPickup);
  if (fx.goldPickup) { S.gold += fx.goldPickup; S.goldEarned += fx.goldPickup; }
  log(`Relic gained: <b>${name}</b> — ${relicByName[name].text}`);
}
function gainPotion(name) {
  if (S.potions.length >= 3) { log('Potion belt full — potion left behind.'); return false; }
  S.potions.push(name); log(`Potion gained: <b>${name}</b>.`); return true;
}
function usePotion(i) {
  const B = S.battle, name = S.potions[i];
  if (!B || !name || B.busy) return;
  S.potions.splice(i, 1);
  const fx = potionByName[name].fx;
  if (fx.aoeDmg) for (const e of B.enemies) if (e.hp > 0) damageEnemy(e, fx.aoeDmg);
  if (fx.aoePoison) for (const e of B.enemies) if (e.hp > 0) e.poison += fx.aoePoison;
  if (fx.block) B.block += fx.block;
  if (fx.draw) drawCards(fx.draw);
  if (fx.energy) B.energy += fx.energy;
  if (fx.str) B.str += fx.str;
  if (fx.thorns) B.thorns += fx.thorns;
  if (fx.heal) S.hp = Math.min(S.maxhp, S.hp + fx.heal);
  log(`You drink <b>${name}</b>.`); sfx.gold();
  if (B.enemies.every(e => e.hp <= 0)) return winBattle();
  render();
}
function randomRelic() {
  const pool = RELICS.filter(r => !S.relics.includes(r.name));
  return pool.length ? pick(pool).name : null;
}

// ---------- cards ----------
function cardFx(inst) {
  const base = cardByName[inst.name], fx = { ...base.fx };
  if (inst.up) {
    if (fx.dmg) fx.dmg += fx.hits > 1 ? 2 : 3;
    if (fx.block) fx.block += 3;
    if (fx.poison) fx.poison += 2;
    if (fx.heal) fx.heal += 4;
    if (fx.vuln) fx.vuln += 1;
    if (fx.weak) fx.weak += 1;
  }
  return fx;
}
function cardText(inst) {
  const fx = cardFx(inst), parts = [];
  if (fx.dmg) parts.push(`Deal <b>${fx.dmg}</b> damage${fx.hits > 1 ? ` <b>${fx.hits}</b> times` : ''}${fx.aoe ? ' to <b>ALL</b> enemies' : ''}.`);
  if (fx.block) parts.push(`Gain <b>${fx.block}</b> Block.`);
  if (fx.poison) parts.push(`Apply <b>${fx.poison}</b> Poison${fx.aoe ? ' to ALL enemies' : ''}.`);
  if (fx.vuln) parts.push(`Apply <b>${fx.vuln}</b> Vulnerable.`);
  if (fx.weak) parts.push(`Apply <b>${fx.weak}</b> Weak.`);
  if (fx.str) parts.push(`Gain <b>${fx.str}</b> Strength.`);
  if (fx.dex) parts.push(`Gain <b>${fx.dex}</b> Dexterity.`);
  if (fx.thorns) parts.push(`Gain <b>${fx.thorns}</b> Thorns.`);
  if (fx.regen) parts.push(`Gain <b>${fx.regen}</b> Regen.`);
  if (fx.draw) parts.push(`Draw <b>${fx.draw}</b> card${fx.draw > 1 ? 's' : ''}.`);
  if (fx.energy) parts.push(`Gain <b>${fx.energy}</b> Energy.`);
  if (fx.heal) parts.push(`Heal <b>${fx.heal}</b> HP.`);
  if (fx.gold) parts.push(fx.gold > 0 ? `Gain <b>${fx.gold}</b> gold.` : `Lose <b>${-fx.gold}</b> gold.`);
  if (fx.self) parts.push(`Lose <b>${fx.self}</b> HP.`);
  if (fx.exhaust) parts.push('<i>Exhaust.</i>');
  return parts.join(' ');
}
function needsTarget(inst) { const fx = cardFx(inst); return !fx.aoe && (fx.dmg || fx.poison || fx.vuln || fx.weak); }
function rewardPool() { return CARDS.filter(c => c.rarity !== 'starter'); }
function rollCardChoices(n) {
  const out = [], pool = rewardPool();
  while (out.length < n) {
    const r = rng(), rarity = r < .58 ? 'common' : r < .88 ? 'uncommon' : 'rare';
    const c = pick(pool.filter(x => x.rarity === rarity));
    if (!out.includes(c.name)) out.push(c.name);
  }
  return out;
}

// ---------- battle ----------
function spawnEnemies(type) {
  const scale = 1 + S.floor * 0.05;
  const mk = def => ({ def, name: def.name, glyph: def.glyph, color: def.color,
    hp: Math.round(def.hp * scale), maxhp: Math.round(def.hp * scale),
    block: 0, str: 0, poison: 0, vuln: 0, weak: 0, intent: null, lastKind: null });
  if (type === 'boss') return [mk(ENEMIES.find(e => e.tier === 'boss'))];
  if (type === 'elite') {
    const list = [mk(pick(ENEMIES.filter(e => e.tier === 'elite')))];
    if (S.floor >= 7) list.push(mk(pick(ENEMIES.filter(e => e.tier === 'normal'))));
    return list;
  }
  const count = S.floor === 0 ? 1 : S.floor >= 7 ? ri(2, 3) : ri(1, 2);
  return Array.from({ length: count }, () => mk(pick(ENEMIES.filter(e => e.tier === 'normal'))));
}
function chooseIntent(e) {
  let moves = e.def.moves.filter(m => !(m.k === 'buff' && e.lastKind === 'buff'));
  e.intent = pick(moves); e.lastKind = e.intent.k;
}
function atkVal(e, m) { return Math.max(0, Math.round((m.v * .85 + e.str) * (e.weak ? .75 : 1))); }
function intentText(e) {
  const m = e.intent; if (!m) return '';
  if (m.k === 'atk') { return `⚔ ${atkVal(e, m)}${m.hits > 1 ? '×' + m.hits : ''}`; }
  if (m.k === 'def') return `🛡 ${m.v}`;
  if (m.k === 'buff') return `⬆ +${m.v} Str`;
  if (m.k === 'debuff') return `☠ Weak/Vuln ${m.v}`;
  if (m.k === 'poison') return `☣ Poison ${m.v}`;
  return '';
}
function startBattle(type) {
  const B = S.battle = {
    type, enemies: spawnEnemies(type), turn: 0, busy: false, selected: -1,
    hand: [], drawPile: shuffle(S.deck.map(c => ({ ...c }))), discard: [], exhaust: [],
    block: 0, energy: 3, str: 0, dex: 0, thorns: 0, regen: 0,
    pWeak: 0, pVuln: 0, pPoison: 0, firstAttackUsed: false, banked: 0,
  };
  // hero passives + relic battle-start effects
  if (S.hero.id === 'knight') B.block += 8;
  if (S.hero.id === 'warden') B.thorns += 3;
  B.block += rfx('startBlock'); B.str += rfx('startStr'); B.dex += rfx('startDex');
  B.thorns += rfx('startThorns'); B.regen += rfx('startRegen');
  if (rfx('startSelf')) S.hp -= rfx('startSelf');
  if (rfx('battleStartHeal')) S.hp = Math.min(S.maxhp, S.hp + rfx('battleStartHeal'));
  for (const e of B.enemies) {
    if (S.hero.id === 'venom') e.poison += 4;
    e.poison += rfx('enemyPoison'); e.weak += rfx('enemyWeak');
    chooseIntent(e);
  }
  S.screen = 'battle'; S.battles++;
  log(type === 'boss' ? '<b>The Cinderthrone Usurper</b> rises from the throne of ash!' :
      `${B.enemies.map(e => e.name).join(' and ')} block${B.enemies.length > 1 ? '' : 's'} the stair!`);
  startTurn(true);
}
function drawCards(n) {
  const B = S.battle;
  for (let i = 0; i < n; i++) {
    if (!B.drawPile.length) { B.drawPile = shuffle(B.discard); B.discard = []; }
    if (!B.drawPile.length) return;
    if (B.hand.length < 10) B.hand.push(B.drawPile.pop());
  }
}
function startTurn(first = false) {
  const B = S.battle;
  B.turn++; B.selected = -1; B.firstAttackUsed = false;
  if (!first) B.block = 0;
  B.energy = 3 + B.banked; B.banked = 0;
  if (B.turn === 1) {
    B.energy += rfx('firstEnergy') + (S.hero.id === 'chrono' ? 1 : 0);
  }
  if (B.regen) S.hp = Math.min(S.maxhp, S.hp + B.regen);
  if (B.pPoison) { S.hp -= B.pPoison; log(`Poison burns you for ${B.pPoison}.`); B.pPoison--; if (checkDeath()) return; }
  let draw = 5;
  if (B.turn === 1) draw += rfx('firstDraw') + (S.hero.id === 'duelist' ? 2 : 0);
  drawCards(draw);
  render();
}
function damageEnemy(e, raw) {
  const B = S.battle;
  let dmg = Math.round(raw * (e.vuln ? 1.5 : 1));
  const blocked = Math.min(e.block, dmg); e.block -= blocked; dmg -= blocked;
  e.hp -= dmg; e.flash = dmg + blocked;
  if (e.def.tier === 'boss' && !e.enraged && e.hp > 0 && e.hp <= e.maxhp / 2) {
    e.enraged = true; e.str += 3;
    log('<b>The Usurper ENRAGES</b> — the throne itself burns (+3 Strength)!');
  }
  if (e.hp <= 0 && !e.counted) {
    e.counted = true; S.kills++;
    log(`<b>${e.name}</b> crumbles to ash!`);
    if (rfx('killHeal')) S.hp = Math.min(S.maxhp, S.hp + rfx('killHeal'));
    if (rfx('killGold')) { S.gold += rfx('killGold'); S.goldEarned += rfx('killGold'); }
    if (rfx('killEnergy')) B.banked += rfx('killEnergy');
  }
  return dmg;
}
function damagePlayer(raw) {
  const B = S.battle;
  let dmg = Math.round(raw * (B.pVuln ? 1.5 : 1));
  const blocked = Math.min(B.block, dmg); B.block -= blocked; dmg -= blocked;
  S.hp -= dmg;
  return dmg;
}
function checkDeath() {
  if (S.hp > 0) return false;
  if (rfx('phoenix') && !S.phoenixUsed) {
    S.phoenixUsed = true; S.hp = 10;
    log('<b>Phoenix Down</b> flares — you rise at 10 HP!');
    return false;
  }
  S.hp = 0; S.screen = 'defeat'; sfx.lose(); render();
  return true;
}
function playCard(handIdx, targetIdx = -1) {
  const B = S.battle, inst = B.hand[handIdx];
  if (!inst || B.busy) return;
  const def = cardByName[inst.name], fx = cardFx(inst);
  if (def.cost > B.energy) { log('Not enough Energy.'); render(); return; }
  const alive = B.enemies.map((e, i) => [e, i]).filter(([e]) => e.hp > 0);
  if (needsTarget(inst) && targetIdx < 0) {
    if (alive.length === 1) targetIdx = alive[0][1];
    else { B.selected = handIdx; log(`Choose a target for <b>${inst.name}</b>.`); render(); return; }
  }
  B.energy -= def.cost; B.hand.splice(handIdx, 1); B.selected = -1; S.cardsPlayed++;
  const targets = fx.aoe ? alive.map(([e]) => e) : (targetIdx >= 0 ? [B.enemies[targetIdx]] : []);
  let dealt = 0;
  if (fx.dmg) {
    let per = fx.dmg + B.str + rfx('dmgBonus');
    if (S.hero.id === 'pyro' && !B.firstAttackUsed) per += 4;
    if (B.pWeak) per = Math.floor(per * .75);
    for (const e of targets) for (let h = 0; h < (fx.hits || 1); h++) if (e.hp > 0) dealt += damageEnemy(e, per);
    B.firstAttackUsed = true; sfx.hit();
  } else sfx.card();
  for (const e of targets) {
    if (fx.poison) e.poison += fx.poison + rfx('poisonBonus');
    if (fx.vuln) e.vuln += fx.vuln;
    if (fx.weak) e.weak += fx.weak;
  }
  if (fx.block) { B.block += fx.block + B.dex + rfx('blockBonus'); sfx.block(); }
  if (fx.str) B.str += fx.str;
  if (fx.dex) B.dex += fx.dex;
  if (fx.thorns) B.thorns += fx.thorns;
  if (fx.regen) B.regen += fx.regen;
  if (fx.energy) B.energy += fx.energy;
  if (fx.heal) S.hp = Math.min(S.maxhp, S.hp + fx.heal);
  if (fx.gold) { S.gold = Math.max(0, S.gold + fx.gold); if (fx.gold > 0) { S.goldEarned += fx.gold; sfx.gold(); } }
  if (fx.self) S.hp -= fx.self;
  if (fx.draw) drawCards(fx.draw);
  (fx.exhaust ? B.exhaust : B.discard).push(inst);
  log(`You play <b>${inst.name}${inst.up ? '+' : ''}</b>${dealt ? ` for ${dealt} damage` : ''}.`);
  if (checkDeath()) return;
  if (B.enemies.every(e => e.hp <= 0)) return winBattle();
  render();
}
function endTurn() {
  const B = S.battle;
  if (B.busy) return;
  B.busy = true; B.selected = -1;
  B.discard.push(...B.hand); B.hand = [];
  // poison ticks, then enemies act
  for (const e of B.enemies) if (e.hp > 0 && e.poison) {
    e.hp -= e.poison; log(`Poison deals ${e.poison} to ${e.name}.`); e.poison--;
    if (e.hp <= 0 && !e.counted) { e.counted = true; S.kills++; log(`<b>${e.name}</b> dissolves!`); }
  }
  if (B.enemies.every(e => e.hp <= 0)) { B.busy = false; return winBattle(); }
  render();
  let i = 0;
  const step = () => {
    while (i < B.enemies.length && B.enemies[i].hp <= 0) i++;
    if (i >= B.enemies.length) {
      for (const e of B.enemies) { if (e.vuln) e.vuln--; if (e.weak) e.weak--; e.block = 0; if (e.hp > 0) chooseIntent(e); }
      if (B.pWeak) B.pWeak--; if (B.pVuln) B.pVuln--;
      B.busy = false;
      if (!checkDeath()) startTurn();
      return;
    }
    const e = B.enemies[i++], m = e.intent;
    if (m.k === 'atk') {
      let total = 0;
      for (let h = 0; h < (m.hits || 1); h++) {
        total += damagePlayer(atkVal(e, m));
        if (B.thorns && e.hp > 0) damageEnemy(e, B.thorns);
      }
      log(`${e.name} attacks for ${total}${B.thorns ? ` (Thorns bite back)` : ''}.`); sfx.hit();
    } else if (m.k === 'def') { e.block += m.v; log(`${e.name} gains ${m.v} Block.`); }
    else if (m.k === 'buff') { e.str += m.v; log(`${e.name} gains ${m.v} Strength!`); }
    else if (m.k === 'debuff') { B.pWeak += m.v; B.pVuln += m.v; log(`${e.name} curses you: Weak & Vulnerable ${m.v}.`); }
    else if (m.k === 'poison') { B.pPoison += m.v; log(`${e.name} poisons you (${m.v}).`); }
    if (B.enemies.every(x => x.hp <= 0)) { B.busy = false; return winBattle(); }
    if (checkDeath()) return;
    render();
    setTimeout(step, SHOT ? 0 : 420);
  };
  setTimeout(step, SHOT ? 0 : 350);
}
function winBattle() {
  const B = S.battle;
  S.hp = Math.min(S.maxhp, S.hp + 3); // catch your breath on the stair
  if (S.hero.id === 'cleric') S.hp = Math.min(S.maxhp, S.hp + 4);
  if (rfx('battleHeal')) S.hp = Math.min(S.maxhp, S.hp + rfx('battleHeal'));
  if (B.type === 'boss') { S.screen = 'victory'; sfx.win(); render(); return; }
  let gold = B.type === 'elite' ? ri(45, 70) : ri(18, 34);
  gold = Math.round(gold * (1 + rfx('goldBonus')) * (S.hero.id === 'gambler' ? 1.3 : 1));
  S.gold += gold; S.goldEarned += gold; sfx.gold();
  const relic = B.type === 'elite' ? randomRelic() : null;
  if (relic) gainRelic(relic);
  const potion = rng() < .45 ? pick(POTIONS).name : null;
  if (potion) gainPotion(potion);
  S.reward = { gold, relic, potion, choices: rollCardChoices(3 + rfx('extraChoice')) };
  S.screen = 'reward'; render();
}

// ---------- nodes: shop / rest / event ----------
function enterNode(id) {
  const node = nodeById(id);
  S.pos = id; S.done.add(id); S.floor = node.floor;
  if (node.type === 'battle' || node.type === 'elite' || node.type === 'boss') return startBattle(node.type);
  if (node.type === 'shop') {
    const disc = 1 - rfx('shopDiscount');
    const price = r => Math.round((r === 'rare' ? 150 : r === 'uncommon' ? 85 : 50) * disc);
    S.shop = {
      cards: rollCardChoices(4).map(name => ({ name, price: price(cardByName[name].rarity), sold: false })),
      relics: [randomRelic(), randomRelic()].filter(Boolean).map(name => ({ name, price: Math.round(140 * disc), sold: false })),
      removePrice: Math.round(75 * disc), removed: false,
      potion: { name: pick(POTIONS).name, price: Math.round(45 * disc), sold: false },
    };
    S.screen = 'shop';
  } else if (node.type === 'rest') { S.screen = 'rest'; }
  else if (node.type === 'event') { S.event = pick(EVENTS); S.screen = 'event'; }
  render();
}
function applyEventFx(fx) {
  const msgs = [];
  if (fx.gamble) { if (rng() < .5) { S.gold += 90; S.goldEarned += 90; msgs.push('You win 90 gold!'); sfx.gold(); } else { S.hp -= 10; msgs.push('The ghost wins. You lose 10 HP.'); } }
  if (fx.gold) { if (fx.gold < 0 && S.gold < -fx.gold) { msgs.push('Not enough gold.'); } else { S.gold += fx.gold; if (fx.gold > 0) S.goldEarned += fx.gold; msgs.push(`${fx.gold > 0 ? '+' : ''}${fx.gold} gold.`); } }
  if (fx.self) { S.hp -= fx.self; msgs.push(`-${fx.self} HP.`); }
  if (fx.heal) { S.hp = Math.min(S.maxhp, S.hp + fx.heal); msgs.push(`Healed ${fx.heal} HP.`); }
  if (fx.maxHp) { S.maxhp += fx.maxHp; S.hp += fx.maxHp; msgs.push(`+${fx.maxHp} Max HP.`); }
  if (fx.relic) { const r = randomRelic(); if (r) { gainRelic(r); msgs.push(`Relic: ${r}.`); } }
  if (fx.rareCard) { const c = pick(CARDS.filter(x => x.rarity === 'rare')); S.deck.push({ name: c.name, up: false }); msgs.push(`Card gained: ${c.name}.`); }
  if (fx.potion) for (let k = 0; k < fx.potion; k++) { const p = pick(POTIONS).name; if (gainPotion(p)) msgs.push(`Potion: ${p}.`); }
  if (fx.gambleHurt && rng() < .5) { S.hp -= fx.gambleHurt; msgs.push(`It wakes! -${fx.gambleHurt} HP.`); }
  if (fx.removeCard && S.deck.length > 5) { const i = ri(0, S.deck.length - 1); msgs.push(`Removed ${S.deck[i].name}.`); S.deck.splice(i, 1); }
  if (fx.upgradeCard) for (let k = 0; k < fx.upgradeCard; k++) {
    const pool = S.deck.filter(c => !c.up);
    if (pool.length) { const c = pick(pool); c.up = true; msgs.push(`Upgraded ${c.name}.`); }
  }
  return msgs.join(' ') || 'Nothing happens.';
}

// ---------- rendering ----------
function topbar() {
  if (!S || !S.hero) return '';
  const pct = Math.max(0, Math.round(S.hp / S.maxhp * 100));
  return `<div class="topbar">
    <span class="brand">♚ Cinderthrone</span>
    <span class="stat">${S.hero.glyph} <b>${S.hero.name}</b></span>
    <span class="hpbar"><i style="width:${pct}%"></i><span>♥ ${S.hp} / ${S.maxhp}</span></span>
    <span class="stat">♦ <b>${S.gold}</b> gold</span>
    <span class="stat">Floor <b>${S.floor + 1}</b> / 11</span>
    <span class="stat">Score <b>${score()}</b></span>
    <span class="relicbar">${S.relics.map(r => `<span class="relic" title="${r} — ${relicByName[r].text}">${relicByName[r].glyph}</span>`).join('')}</span>
    <button class="iconbtn" data-act="deck">Deck (${S.deck.length})</button>
    <button class="iconbtn" data-act="howto">How to play</button>
    <button class="iconbtn" data-act="mute">${muted ? '🔇' : '🔊'}</button>
  </div>`;
}
function cardHTML(inst, opts = {}) {
  const def = cardByName[inst.name], sc = SCHOOLS[def.school];
  const playable = opts.playable !== false;
  return `<div class="card ${def.rarity} ${opts.big ? 'big' : ''} ${playable ? 'playable' : 'unplayable'} ${opts.selected ? 'selected' : ''}"
      ${opts.act ? `data-act="${opts.act}" data-i="${opts.i}"` : ''} title="${def.name}">
    <div class="cost">${def.cost}</div>
    <div class="cname">${inst.name}${inst.up ? '+' : ''}</div>
    <div class="art" style="background:linear-gradient(150deg, ${sc.color}, #2c1c4a)">${sc.glyph}</div>
    <div class="ctype">${def.type} · ${sc.label}</div>
    <div class="ctext">${cardText(inst)}</div>
    <div class="cfoot"><span>${def.rarity}</span><span>${sc.glyph} ${sc.label}</span></div>
  </div>`;
}
function badges(e) {
  const b = [];
  if (e.block) b.push(`<span class="badge blockb">🛡 ${e.block}</span>`);
  if (e.str) b.push(`<span class="badge">⬆ Str ${e.str}</span>`);
  if (e.poison) b.push(`<span class="badge poison">☣ Poison ${e.poison}</span>`);
  if (e.vuln) b.push(`<span class="badge vuln">Vulnerable ${e.vuln}</span>`);
  if (e.weak) b.push(`<span class="badge weak">Weak ${e.weak}</span>`);
  return b.join('');
}
function renderBattle() {
  const B = S.battle;
  const enemies = B.enemies.map((e, i) => `
    <div class="enemy ${e.def.tier === 'boss' ? 'boss' : ''} ${e.hp <= 0 ? 'dead' : ''} ${e.flash ? 'hit' : ''} ${B.selected >= 0 && e.hp > 0 ? 'targetable' : ''}"
         data-act="target" data-i="${i}">
      ${e.flash ? `<span class="floatnum">-${e.flash}</span>` : ''}
      <div class="intent ${e.intent && e.intent.k === 'def' ? 'def' : e.intent && e.intent.k === 'buff' ? 'buff' : ''}">${e.hp > 0 ? intentText(e) : '☠'}</div>
      <div class="portrait" style="--ec:${e.color}">${e.glyph}</div>
      <h3>${e.name}</h3>
      <div class="hpbar ehp"><i style="width:${Math.max(0, e.hp / e.maxhp * 100)}%"></i><span>♥ ${Math.max(0, e.hp)} / ${e.maxhp}</span></div>
      <div class="badges">${badges(e)}</div>
    </div>`).join('');
  const pBadges = [
    B.block ? `<span class="badge blockb">🛡 Block ${B.block}</span>` : '',
    B.str ? `<span class="badge">⬆ Str ${B.str}</span>` : '',
    B.dex ? `<span class="badge">Dex ${B.dex}</span>` : '',
    B.thorns ? `<span class="badge poison">♣ Thorns ${B.thorns}</span>` : '',
    B.regen ? `<span class="badge poison">♥ Regen ${B.regen}</span>` : '',
    B.pWeak ? `<span class="badge weak">Weak ${B.pWeak}</span>` : '',
    B.pVuln ? `<span class="badge vuln">Vulnerable ${B.pVuln}</span>` : '',
    B.pPoison ? `<span class="badge poison">☣ Poison ${B.pPoison}</span>` : '',
  ].join('');
  const hand = B.hand.map((inst, i) => cardHTML(inst, {
    act: 'play', i, selected: B.selected === i,
    playable: cardByName[inst.name].cost <= B.energy && !B.busy,
  })).join('');
  return `${topbar()}<div class="table">
    <div class="enemies">${enemies}</div>
    <div class="midrow">
      <div class="heroplate"><span class="glyph" style="color:${S.hero.color}">${S.hero.glyph}</span>
        <div><h3>${S.hero.name}</h3><div class="badges" style="justify-content:flex-start">${pBadges || '<span class="badge">Turn ' + B.turn + '</span>'}</div></div>
      </div>
      <div class="log">${S.log.slice(-2).map(m => `<div>${m}</div>`).join('')}</div>
      <div class="potions" title="Potion belt (click to drink)">
        ${[0,1,2].map(i => S.potions[i]
          ? `<button class="potion" data-act="usepotion" data-i="${i}" style="--pc:${potionByName[S.potions[i]].color}" title="${S.potions[i]} — ${potionByName[S.potions[i]].text}">${potionByName[S.potions[i]].glyph}</button>`
          : '<span class="potion empty">·</span>').join('')}
        <small>potions</small>
      </div>
    </div>
    <div class="handrow">
      <div class="pile"><div class="stack">♠</div>Draw<br><b>${B.drawPile.length}</b></div>
      <div class="energy"><div>${B.energy}<small>ENERGY</small></div></div>
      <div class="hand">${hand || '<div style="color:#fff;font-size:18px">No cards in hand — end your turn.</div>'}</div>
      <button class="bigbtn endturn" data-act="endturn" ${B.busy ? 'disabled' : ''}>End Turn ▸</button>
      <div class="pile discard"><div class="stack">♣</div>Discard<br><b>${B.discard.length}</b></div>
    </div>
  </div>`;
}
function renderTitle() {
  return `<div class="screen">
    <h1 class="title">Cinderthrone</h1>
    <div class="subtitle">A roguelike deckbuilder — climb eleven floors, forge a deck, dethrone the Usurper.</div>
    <div class="features">
      <span class="feature"><b>120</b> cards</span><span class="feature"><b>8</b> heroes</span>
      <span class="feature"><b>40</b> relics</span><span class="feature"><b>11</b> floors, branching map</span>
      <span class="feature"><b>8</b> potions</span><span class="feature">Boss <b>intent</b> telegraphs</span>
    </div>
    <h2 class="head">Choose your hero</h2>
    <div class="heroes">${HEROES.map((h, i) => `
      <div class="hero" data-act="hero" data-i="${i}">
        <div class="glyph" style="color:${h.color}">${h.glyph}</div>
        <h3>${h.name}</h3><div class="htitle">${h.title}</div>
        <div class="hhp">♥ ${h.hp + 6} HP</div>
        <div class="passive">${h.passive}</div>
      </div>`).join('')}
    </div>
    <p style="margin-top:14px;color:var(--muted)">Click cards to play them · <span class="kbd">1</span>–<span class="kbd">9</span> play by position · <span class="kbd">Space</span> ends turn · <span class="kbd">D</span> views deck
    &nbsp;<button class="iconbtn" data-act="library">Browse all 120 cards</button></p>
  </div>`;
}
function renderMap() {
  const avail = new Set(availableNodes());
  const floors = [...S.map].reverse().map(nodes => `<div class="mapfloor">${nodes.map(n => `
    <div class="node ${n.type === 'boss' ? 'boss' : ''} ${S.done.has(n.id) ? 'done' : ''} ${avail.has(n.id) ? 'avail' : ''}"
         ${avail.has(n.id) ? `data-act="node" data-id="${n.id}"` : ''} title="${NODE_META[n.type].label}">
      ${S.done.has(n.id) ? '✓' : NODE_META[n.type].glyph}<small>${NODE_META[n.type].label}</small>
    </div>`).join('')}</div>`).join('');
  return `${topbar()}<div class="screen">
    <h2 class="head">The Ashen Stair — choose your path</h2>
    <div class="mapwrap">${floors}</div>
    <div class="maplegend"><span>⚔ Battle</span><span>♜ Elite (relic!)</span><span>♦ Shop</span><span>♨ Rest / upgrade</span><span>? Event</span><span>♚ Boss on floor 11</span></div>
  </div>`;
}
function renderReward() {
  const r = S.reward;
  return `${topbar()}<div class="screen">
    <h2 class="head">Victory! +${r.gold} gold${r.relic ? ` · Relic: ${r.relic}` : ''}${r.potion ? ` · Potion: ${r.potion}` : ''}</h2>
    <p style="font-size:18px;margin-bottom:18px">Choose a card to add to your deck (${S.deck.length} cards), or skip.</p>
    <div class="row">${r.choices.map((name, i) => cardHTML({ name, up: false }, { big: true, act: 'reward', i })).join('')}</div>
    <button class="bigbtn" style="margin-top:26px" data-act="skipreward">Skip card ▸</button>
  </div>`;
}
function renderShop() {
  const sh = S.shop;
  return `${topbar()}<div class="screen">
    <h2 class="head">♦ The Gilded Stall ♦</h2>
    <div class="row">${sh.cards.map((c, i) => `<div class="cardwrap">
      ${cardHTML({ name: c.name, up: false }, { act: c.sold ? '' : 'buycard', i, playable: !c.sold && S.gold >= c.price })}
      <div class="price">${c.sold ? 'SOLD' : '♦ ' + c.price + ' gold'}</div></div>`).join('')}
    </div>
    <div class="row" style="margin-top:22px">
      ${sh.relics.map((r, i) => `<button class="choice" data-act="buyrelic" data-i="${i}" ${r.sold || S.gold < r.price ? 'disabled' : ''}>
        ${relicByName[r.name].glyph} <b>${r.name}</b> — ${relicByName[r.name].text}<br><span style="color:var(--gold2)">${r.sold ? 'SOLD' : '♦ ' + r.price + ' gold'}</span></button>`).join('')}
      <button class="choice" data-act="buypotion" ${sh.potion.sold || S.gold < sh.potion.price || S.potions.length >= 3 ? 'disabled' : ''}>
        ${potionByName[sh.potion.name].glyph} <b>${sh.potion.name}</b> — ${potionByName[sh.potion.name].text}<br><span style="color:var(--gold2)">${sh.potion.sold ? 'SOLD' : '♦ ' + sh.potion.price + ' gold'}</span></button>
      <button class="choice" data-act="removecard" ${sh.removed || S.gold < sh.removePrice ? 'disabled' : ''}>
        ✂ Card removal service — remove a card from your deck<br><span style="color:var(--gold2)">${sh.removed ? 'USED' : '♦ ' + sh.removePrice + ' gold'}</span></button>
    </div>
    <button class="bigbtn" style="margin-top:26px" data-act="leaveshop">Leave shop ▸</button>
  </div>`;
}
function renderRest() {
  const heal = Math.round(S.maxhp * .3 * (1 + rfx('restBonus')));
  return `${topbar()}<div class="screen"><div class="panel">
    <h2 class="head">♨ A quiet landing</h2>
    <p>The coals are warm and the stair is silent. Rest, or sharpen a card for the climb ahead.</p>
    <div class="choices">
      <button class="choice" data-act="restheal">Rest — heal <b>${heal}</b> HP (now ${S.hp}/${S.maxhp})</button>
      <button class="choice" data-act="restupgrade">Forge — upgrade a card in your deck</button>
    </div></div></div>`;
}
function renderEvent() {
  const ev = S.event;
  return `${topbar()}<div class="screen"><div class="panel">
    <h2 class="head">${ev.title}</h2><p>${ev.text}</p>
    <div class="choices">${ev.choices.map((c, i) =>
      `<button class="choice" data-act="event" data-i="${i}">${c.label}</button>`).join('')}
    </div></div></div>`;
}
function renderEnd(win) {
  return `${topbar()}<div class="screen">
    <h1 class="title" style="${win ? '' : 'filter:grayscale(.7)'}">${win ? '♚ Throne Reclaimed' : '☠ The Stair Claims You'}</h1>
    <div class="subtitle">${win
      ? `${S.hero.name} sits the Cinderthrone. The ash settles; the kingdom breathes again.`
      : `${S.hero.name} falls on floor ${S.floor + 1}. The Usurper keeps the throne — this time.`}</div>
    <div class="endstats">
      <div><b>${score()}</b><span>Final score</span></div>
      <div><b>${S.floor + 1}</b><span>Floors climbed</span></div>
      <div><b>${S.kills}</b><span>Enemies slain</span></div>
      <div><b>${S.deck.length}</b><span>Deck size</span></div>
      <div><b>${S.relics.length}</b><span>Relics</span></div>
      <div><b>${S.cardsPlayed}</b><span>Cards played</span></div>
    </div>
    ${S.relics.length ? `<p style="color:var(--muted);font-size:16px;margin-bottom:16px">Relics carried: ${S.relics.join(' · ')}</p>` : ''}
    <button class="bigbtn" data-act="again">${win ? 'Climb again ▸' : 'Try another hero ▸'}</button>
    <p style="margin-top:18px;color:var(--muted)">120 cards · 8 heroes · 40 relics · a new branching map every run</p>
  </div>`;
}
let overlay = null;
function render() {
  let html = '';
  if (!S) html = renderTitle();
  else if (S.screen === 'map') html = renderMap();
  else if (S.screen === 'battle') html = renderBattle();
  else if (S.screen === 'reward') html = renderReward();
  else if (S.screen === 'shop') html = renderShop();
  else if (S.screen === 'rest') html = renderRest();
  else if (S.screen === 'event') html = renderEvent();
  else if (S.screen === 'victory') html = renderEnd(true);
  else if (S.screen === 'defeat') html = renderEnd(false);
  else if (S.screen === 'upgrade' || S.screen === 'remove') {
    const act = S.screen === 'upgrade' ? 'pickupgrade' : 'pickremove';
    html = `${topbar()}<div class="screen"><h2 class="head">${S.screen === 'upgrade' ? 'Choose a card to upgrade' : 'Choose a card to remove'}</h2>
      <div class="deckgrid">${S.deck.map((c, i) => cardHTML(c, { act, i, playable: S.screen !== 'upgrade' || !c.up })).join('')}</div>
      <button class="bigbtn" data-act="back">Back</button></div>`;
  }
  if (overlay === 'deck' && S) {
    html += `<div class="modal"><div class="panel" style="max-width:1060px">
      <h2 class="head">Your deck (${S.deck.length} cards)</h2>
      <div class="deckgrid">${[...S.deck].sort((a, b) => a.name.localeCompare(b.name)).map(c => cardHTML(c)).join('')}</div>
      <button class="bigbtn" data-act="closeoverlay">Close</button></div></div>`;
  } else if (overlay === 'library') {
    html += `<div class="modal"><div class="panel" style="max-width:1120px">
      <h2 class="head">Card Library — all 120 cards</h2>
      <div class="deckgrid">${CARDS.map(c => cardHTML({ name: c.name, up: false })).join('')}</div>
      <button class="bigbtn" data-act="closeoverlay">Close</button></div></div>`;
  } else if (overlay === 'howto') {
    html += `<div class="modal"><div class="panel howto">
      <h2 class="head">How to play</h2>
      <ul>
        <li><b>Goal:</b> climb 11 floors of the branching map and defeat the Cinderthrone Usurper.</li>
        <li><b>Battle:</b> you have 3 Energy per turn. Click a card to play it; targeted cards then ask you to click an enemy. The badge above each enemy is its <b>intent</b> — exactly what it will do next.</li>
        <li><b>Block</b> absorbs damage and expires at your next turn. <b>Poison</b> ticks every turn, <b>Vulnerable</b> takes +50% damage, <b>Weak</b> deals -25%.</li>
        <li><b>Deckbuilding:</b> after each battle add 1 of 3 cards (120-card pool). Elites drop relics (40 to find). Shops sell cards, relics and card removal; rests heal or upgrade.</li>
        <li><b>Keys:</b> <span class="kbd">1</span>–<span class="kbd">9</span> play card, <span class="kbd">Space</span> end turn, <span class="kbd">D</span> deck, <span class="kbd">Esc</span> close.</li>
      </ul>
      <div style="text-align:center;margin-top:14px"><button class="bigbtn" data-act="closeoverlay">Close</button></div>
    </div></div>`;
  }
  app.innerHTML = html;
  // clear one-frame damage flashes after paint
  if (S && S.battle) setTimeout(() => S.battle.enemies.forEach(e => e.flash = 0), 900);
}

// ---------- actions ----------
app.addEventListener('click', ev => {
  const el = ev.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act, i = parseInt(el.dataset.i || '-1', 10);
  if (act === 'hero') { newRun(HEROES[i]); sfx.card(); render(); }
  else if (act === 'again') { S = null; overlay = null; render(); }
  else if (act === 'node') enterNode(el.dataset.id);
  else if (act === 'play') playCard(i);
  else if (act === 'target') { const B = S.battle; if (B && B.selected >= 0 && B.enemies[i].hp > 0) playCard(B.selected, i); }
  else if (act === 'endturn') endTurn();
  else if (act === 'usepotion') usePotion(i);
  else if (act === 'buypotion') { const p = S.shop.potion; if (!p.sold && S.gold >= p.price && gainPotion(p.name)) { S.gold -= p.price; p.sold = true; sfx.gold(); } render(); }
  else if (act === 'library') { overlay = 'library'; render(); }
  else if (act === 'reward') { S.deck.push({ name: S.reward.choices[i], up: false }); log(`Added <b>${S.reward.choices[i]}</b> to your deck.`); S.screen = 'map'; render(); }
  else if (act === 'skipreward') { S.screen = 'map'; render(); }
  else if (act === 'buycard') { const c = S.shop.cards[i]; if (!c.sold && S.gold >= c.price) { S.gold -= c.price; c.sold = true; S.deck.push({ name: c.name, up: false }); sfx.gold(); } render(); }
  else if (act === 'buyrelic') { const r = S.shop.relics[i]; if (!r.sold && S.gold >= r.price) { S.gold -= r.price; r.sold = true; gainRelic(r.name); sfx.gold(); } render(); }
  else if (act === 'removecard') { S.screen = 'remove'; render(); }
  else if (act === 'pickremove') { S.gold -= S.shop.removePrice; S.shop.removed = true; log(`Removed ${S.deck[i].name} from your deck.`); S.deck.splice(i, 1); S.screen = 'shop'; render(); }
  else if (act === 'leaveshop') { S.screen = 'map'; render(); }
  else if (act === 'restheal') { const heal = Math.round(S.maxhp * .3 * (1 + rfx('restBonus'))); S.hp = Math.min(S.maxhp, S.hp + heal); log(`You rest and heal ${heal} HP.`); S.screen = 'map'; render(); }
  else if (act === 'restupgrade') { S.screen = 'upgrade'; render(); }
  else if (act === 'pickupgrade') { if (!S.deck[i].up) { S.deck[i].up = true; log(`Upgraded <b>${S.deck[i].name}+</b>.`); S.screen = 'map'; } render(); }
  else if (act === 'event') {
    const msg = applyEventFx(S.event.choices[i].fx);
    log(msg);
    if (checkDeath()) return;
    S.event = { title: S.event.title, text: msg, choices: [{ label: 'Continue up the stair ▸', fx: { done: 1 } }] };
    if (S.event.choices[0].fx.done && el.textContent.includes('Continue')) { S.screen = 'map'; }
    render();
  }
  else if (act === 'back') { S.screen = S.shop && !S.shop.removed ? 'shop' : 'map'; render(); }
  else if (act === 'deck') { overlay = 'deck'; render(); }
  else if (act === 'howto') { overlay = 'howto'; render(); }
  else if (act === 'closeoverlay') { overlay = null; render(); }
  else if (act === 'mute') { muted = !muted; render(); }
});
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape') { overlay = null; if (S && S.battle) S.battle.selected = -1; render(); return; }
  if (!S) return;
  if (ev.key.toLowerCase() === 'd') { overlay = overlay === 'deck' ? null : 'deck'; render(); return; }
  if (S.screen !== 'battle' || overlay) return;
  if (ev.key === ' ') { ev.preventDefault(); endTurn(); }
  const n = parseInt(ev.key, 10);
  if (n >= 1 && n <= 9) playCard(n - 1);
});

// ---------- screenshot staging (?shot=battle|title|map|victory) ----------
function stageShot() {
  if (SHOT === 'title' || !SHOT) { render(); return; }
  newRun(HEROES[1]); // Vexa Emberlyn
  S.floor = 5; S.hp = 51; S.maxhp = 74; S.gold = 213; S.kills = 14;
  S.potions = ['Ember Draught', 'Mana Elixir', 'Dawnwater'];
  ['Ember Heart','Stone Idol','Mana Crystal','Thorn Circlet','Lucky Clover','Whetstone','Star Chart','Golden Scarab']
    .forEach(r => { if (!S.relics.includes(r)) S.relics.push(r); });
  S.deck.push(...['Inferno Lance','Whirlwind','Deadly Poison','Meteor','Battle Trance','Dragonslayer']
    .map(name => ({ name, up: name === 'Inferno Lance' })));
  if (SHOT === 'map') {
    S.pos = S.map[4][1].id;
    S.map.slice(0, 5).forEach((floor, f) => S.done.add(floor[Math.min(1, floor.length - 1)].id));
    S.screen = 'map'; render(); return;
  }
  if (SHOT === 'victory') {
    S.floor = 10; S.kills = 31; S.cardsPlayed = 148; S.gold = 342;
    S.screen = 'victory'; render(); return;
  }
  // battle: richest table — elite + two minions, full hand, statuses up
  startBattle('elite');
  const B = S.battle;
  const matriarch = ENEMIES.find(e => e.name === 'Venom Matriarch');
  B.enemies = [
    { def: matriarch, name: matriarch.name, glyph: matriarch.glyph, color: matriarch.color, hp: 39, maxhp: 78, block: 0, str: 0, poison: 6, vuln: 2, weak: 0, intent: { k: 'atk', v: 9, hits: 2 }, lastKind: 'atk' },
    { def: ENEMIES[0], name: 'Ash Imp', glyph: '♟', color: '#ff7a59', hp: 19, maxhp: 28, block: 0, str: 1, poison: 3, vuln: 0, weak: 1, intent: { k: 'atk', v: 4, hits: 2 }, lastKind: 'atk' },
    { def: ENEMIES[4], name: 'Tide Wraith', glyph: '◆', color: '#4cc9f0', hp: 26, maxhp: 32, block: 8, str: 0, poison: 0, vuln: 1, weak: 0, intent: { k: 'debuff', v: 2 }, lastKind: 'debuff' },
  ];
  B.hand = ['Dragonslayer','Inferno Lance','Whirlwind','Deadly Poison','Mana Shield']
    .map(name => ({ name, up: name === 'Inferno Lance' }));
  B.energy = 3; B.block = 12; B.str = 2; B.thorns = 3; B.regen = 1; B.turn = 4;
  B.drawPile = S.deck.slice(0, 9); B.discard = S.deck.slice(9, 15);
  S.log = ['The Venom Matriarch rears back, poison dripping from her fangs.',
           'Turn 4 — her intent is 8×2. Block, stack Poison, or burst her down?'];
  render();
}
stageShot();
