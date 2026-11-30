import assert from 'node:assert/strict';
import test from 'node:test';
import { loader } from './chat_loader.mjs';

const load = loader({
  '@songloft/plugin-sdk': {
    jsonResponse: value => value,
    parseQuery: query => Object.fromEntries(new URLSearchParams(query)),
  },
  '../utils/http': {
    getHostBaseUrl: () => 'http://speaker.test',
    callHostAPI: async () => ({}),
  },
});
const { ConfigManager } = load('../src/config/manager.ts');
const { PlaylistManagerMap } = load('../src/player/manager.ts');

const account = 'account';
const speaker = 'speaker';
const scope = 'account:speaker';
const music = { id: 11, name: '音乐', labels: [], songCount: 3 };
const book = { id: 10, name: '有声书', labels: ['audiobook'], songCount: 2 };
const SONG_41 = { id: 41, type: 'local', title: '晴天', artist: '周杰伦', duration: 300, url: '/api/v1/songs/41/play' };
const SONG_42 = { id: 42, type: 'local', title: '七里香', artist: '周杰伦', duration: 200, url: '/api/v1/songs/42/play' };
const SONG_43 = { id: 43, type: 'local', title: '夜曲', artist: '周杰伦', duration: 220, url: '/api/v1/songs/43/play' };
const INTERLUDE_SONG = { id: 99, type: 'remote', title: '外歌', artist: '某人', duration: 180, url: '/api/v1/songs/99/play' };

/** 搭一个最小宿主：两个歌单、可点播的独立歌曲、可控的 push 记录。 */
async function fixture(run) {
  const original = { songloft: globalThis.songloft, setTimeout, clearTimeout, setInterval, clearInterval };
  const storage = new Map(Object.entries({
    config: JSON.stringify({ server_host: 'http://speaker.test' }),
    accounts: JSON.stringify([{ id: account, devices: [{ device_id: speaker, play_mode: 'order' }] }]),
  }));
  const pushes = [];
  const tracks = { 11: [SONG_41, SONG_42, SONG_43], 10: [{ id: 32, type: 'local', title: '第一章', artist: '', duration: 100, url: '/api/v1/songs/32/play' }] };
  globalThis.songloft = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    plugin: { getToken: async () => 'fixture-token' },
    storage: {
      get: async key => storage.get(key),
      set: async (key, value) => { storage.set(key, value); },
    },
    playlists: {
      getById: async id => (id === book.id ? book : music),
      getSongs: async id => tracks[id] || [],
    },
    songs: {
      getById: async id => [SONG_41, SONG_42, SONG_43, INTERLUDE_SONG].find(song => song.id === id),
    },
  };
  globalThis.setTimeout = () => 1;
  globalThis.clearTimeout = () => {};
  globalThis.setInterval = () => 1;
  globalThis.clearInterval = () => {};
  const service = {
    getPlayState: async () => ({ status: 1, position: 0, duration: 300 }),
    playURLs: async (targets, url) => {
      pushes.push({ targets, url });
      return targets.map(() => true);
    },
    stopPlay: async () => true,
    pausePlayVerified: async () => 'ok',
    notifyControl() {},
  };
  const config = new ConfigManager();
  const map = new PlaylistManagerMap(service, config);
  const manager = await map.getOrCreate(account, speaker);
  try {
    await run({ storage, pushes, config, map, manager, service });
  } finally {
    map.cleanup();
    Object.assign(globalThis, original);
  }
}

/** 只跑 MusicCommandService 判定树时用的最小宿主。 */
async function withHost(run) {
  const original = globalThis.songloft;
  globalThis.songloft = {
    log: { info() {}, warn() {}, error() {}, debug() {} },
    songs: { getById: async id => [SONG_41, SONG_42, SONG_43, INTERLUDE_SONG].find(song => song.id === id) },
  };
  try {
    return await run();
  } finally {
    globalThis.songloft = original;
  }
}

test('same title+artist already in the current queue is found, local version first', () =>
  fixture(async ({ manager }) => {
    await manager.play(music.id, 0, 'order');
    assert.equal(manager.indexOfSameSongInQueue('晴天', '周杰伦'), 0);
    assert.equal(manager.indexOfSameSongInQueue('  晴  天 ', '周杰伦'), 0);
    assert.equal(manager.indexOfSameSongInQueue('晴天', '别人'), -1);
    assert.equal(manager.indexOfSameSongInQueue('不存在的歌', ''), -1);
  }));

test('interlude freezes the queue, exposes the return target and keeps the song alone', () =>
  fixture(async ({ manager, pushes }) => {
    await manager.play(music.id, 0, 'order');
    const before = pushes.length;
    assert.equal(await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌'), true);

    const status = manager.getStatus();
    assert.ok(status.playlist_id < 0);
    assert.equal(status.playlist_name, '点播：外歌');
    assert.equal(status.current_song.id, 99);
    assert.equal(status.interlude_return_playlist_id, music.id);
    assert.equal(manager.isInInterlude(), true);
    assert.equal(manager.getSongs().length, 1);
    assert.match(pushes.at(-1).url, /\/songs\/99\/play/);
    assert.ok(pushes.length > before);

    const ret = manager.getInterludeReturn();
    assert.equal(ret.playlist_id, music.id);
    assert.equal(ret.interrupted_song_id, SONG_41.id);
    assert.equal(ret.next_song_id, SONG_42.id);
    assert.equal(ret.resume_kind, 'playing');
  }));

test('next during interlude returns to the original playlist next song', () =>
  fixture(async ({ manager, pushes }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    assert.equal(await manager.next(), true);
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().playlist_id, music.id);
    assert.equal(manager.getCurrentSong().id, SONG_42.id);
    assert.match(pushes.at(-1).url, /\/songs\/42\/play/);
  }));

test('natural finish of the interlude returns to the original queue', () =>
  fixture(async ({ manager, pushes }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.advanceToNext();
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().playlist_id, music.id);
    assert.equal(manager.getCurrentSong().id, SONG_42.id);
    assert.match(pushes.at(-1).url, /\/songs\/42\/play/);
  }));

test('previous during interlude goes back to the song before the interrupted one', () =>
  fixture(async ({ manager }) => {
    await manager.play(music.id, 1, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    assert.equal(await manager.previous(), true);
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().playlist_id, music.id);
    assert.equal(manager.getCurrentSong().id, SONG_41.id);
  }));

test('interlude started while paused restores that song at its paused position on natural finish', () =>
  fixture(async ({ manager, pushes, service }) => {
    await manager.play(music.id, 1, 'order');
    // 让位置推进：以 playing 状态前进 30 秒后暂停
    manager.playStartTimeMs = Date.now() - 30000;
    await manager.pause();
    assert.equal(manager.getStatus().state, 'paused');

    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    assert.equal(manager.getInterludeReturn().resume_kind, 'paused');
    assert.ok(manager.getInterludeReturn().paused_position_sec > 0);

    await manager.advanceToNext();
    assert.equal(manager.getCurrentSong().id, SONG_42.id);
    assert.match(pushes.at(-1).url, /seek=/);
    assert.equal(manager.getStatus().state, 'playing');
    void service;
  }));

test('next during a paused-origin interlude advances to the next song in the original playlist', () =>
  fixture(async ({ manager, pushes }) => {
    await manager.play(music.id, 1, 'order');
    manager.playStartTimeMs = Date.now() - 30000;
    await manager.pause();
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');

    assert.equal(await manager.next(), true);
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().playlist_id, music.id);
    assert.equal(manager.getCurrentSong().id, SONG_43.id);
    assert.doesNotMatch(pushes.at(-1).url, /seek=/);
  }));

test('stop drops the pending return, pause keeps it', () =>
  fixture(async ({ manager }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.pause();
    assert.notEqual(manager.getInterludeReturn(), null);

    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.stop(false);
    assert.equal(manager.getInterludeReturn(), null);
    assert.equal(manager.isInInterlude(), false);
  }));

test('interlude does not touch the original playlist progress', () =>
  fixture(async ({ manager, config }) => {
    await manager.play(music.id, 0, 'order');
    const before = await config.getPlaylistProgress(scope, music.id);
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    manager.playStartTimeMs = Date.now() - 5000;
    await manager.pause();
    const after = await config.getPlaylistProgress(scope, music.id);
    assert.deepEqual(after, before);
  }));

test('interlude survives a reload: device config keeps the song and the frozen queue', () =>
  fixture(async ({ manager, config, service }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    manager.playStartTimeMs = Date.now() - 4000;
    await manager.pause();

    const devices = await config.getDevices(account);
    const dev = devices.find(d => d.device_id === speaker);
    assert.equal(dev.playlist_id, 0);
    assert.equal(dev.resume_song_id, INTERLUDE_SONG.id);
    const payload = JSON.parse(dev.interlude);
    assert.equal(payload.song_id, INTERLUDE_SONG.id);
    assert.equal(payload.return.playlist_id, music.id);
    assert.equal(payload.return.next_song_id, SONG_42.id);

    const reloaded = new PlaylistManagerMap(service, new ConfigManager());
    try {
      const restored = await reloaded.getOrCreate(account, speaker);
      assert.equal(restored.isInInterlude(), true);
      assert.equal(restored.getStatus().playlist_name, '点播：外歌');
      assert.equal(restored.getCurrentSong().id, INTERLUDE_SONG.id);
      assert.equal(restored.getInterludeReturn().playlist_id, music.id);
      // 内存队列已丢时，结束插播要回到真实的原歌单
      await restored.advanceToNext();
      assert.equal(restored.getStatus().playlist_id, music.id);
      assert.equal(restored.getCurrentSong().id, SONG_42.id);
    } finally {
      reloaded.cleanup();
    }
  }));

test('random mode resumes with the exact next song captured when the queue was frozen', () =>
  fixture(async ({ manager, config }) => {
    await config.updateDevice(account, speaker, { play_mode: 'random' });
    await manager.play(music.id, 0, 'random');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    const ret = manager.getInterludeReturn();
    assert.ok(ret.next_song_id > 0);

    await manager.next();
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getCurrentSong().id, ret.next_song_id);
    assert.equal(manager.getStatus().play_mode, 'random');
  }));

test('single-song request jumps inside the current queue instead of interluding', () => withHost(async () => {
  const { MusicCommandService } = load('../src/music/service.ts');
  const calls = [];
  const pm = {
    indexOfSameSongInQueue: () => 2,
    playAtIndex: async (index) => { calls.push(['jump', index]); return true; },
    getStatus: () => ({ playlist_id: music.id }),
    beginInterlude: async () => { calls.push(['interlude']); return true; },
    playPlaylistFromSong: async () => { calls.push(['takeover']); return true; },
    play: async () => { calls.push(['play']); return true; },
  };
  const service = Object.assign(Object.create(MusicCommandService.prototype), {});
  const loc = { songId: SONG_42.id, songTitle: '七里香', artist: '周杰伦', playlistId: music.id, playlistName: '音乐', songIndex: 1 };
  assert.equal(await service.playIndexedSong(loc, pm, '', '七里香'), loc);
  assert.deepEqual(calls, [['jump', 2]]);
}));

test('single-song request outside the queue interludes without taking over the playlist', () => withHost(async () => {
  const { MusicCommandService } = load('../src/music/service.ts');
  const calls = [];
  const pm = {
    indexOfSameSongInQueue: () => -1,
    playAtIndex: async () => { calls.push(['jump']); return true; },
    getStatus: () => ({ playlist_id: music.id }),
    beginInterlude: async (song, label) => { calls.push(['interlude', song.id, label]); return true; },
    playPlaylistFromSong: async () => { calls.push(['takeover']); return true; },
    play: async () => { calls.push(['play']); return true; },
  };
  const service = Object.assign(Object.create(MusicCommandService.prototype), {});
  const loc = { songId: SONG_42.id, songTitle: '七里香', artist: '周杰伦', playlistId: music.id, playlistName: '音乐', songIndex: 1 };
  assert.equal(await service.playIndexedSong(loc, pm, '', '七里香'), loc);
  assert.deepEqual(calls, [['interlude', SONG_42.id, '点播：七里香']]);
}));

test('interlude that cannot start falls back to the legacy playlist takeover', () => withHost(async () => {
  const { MusicCommandService } = load('../src/music/service.ts');
  const calls = [];
  const pm = {
    indexOfSameSongInQueue: () => -1,
    playAtIndex: async () => true,
    getStatus: () => ({ playlist_id: music.id }),
    beginInterlude: async () => { calls.push(['interlude']); return false; },
    playPlaylistFromSong: async (playlistId, songId) => { calls.push(['takeover', playlistId, songId]); return true; },
    play: async () => true,
  };
  const service = Object.assign(Object.create(MusicCommandService.prototype), {});
  const loc = { songId: SONG_42.id, songTitle: '七里香', artist: '周杰伦', playlistId: music.id, playlistName: '音乐', songIndex: 1 };
  assert.equal(await service.playIndexedSong(loc, pm, '', '七里香'), loc);
  assert.deepEqual(calls, [['interlude'], ['takeover', music.id, SONG_42.id]]);
}));

test('interlude failure that already resumed the previous queue skips legacy takeover', () => withHost(async () => {
  const { MusicCommandService } = load('../src/music/service.ts');
  const calls = [];
  const pm = {
    indexOfSameSongInQueue: () => -1,
    playAtIndex: async () => true,
    getStatus: () => ({ playlist_id: music.id, state: 'playing' }),
    beginInterlude: async () => { calls.push(['interlude']); return false; },
    playPlaylistFromSong: async (playlistId, songId) => { calls.push(['takeover', playlistId, songId]); return true; },
    play: async () => true,
  };
  const service = Object.assign(Object.create(MusicCommandService.prototype), {});
  const loc = { songId: SONG_42.id, songTitle: '七里香', artist: '周杰伦', playlistId: music.id, playlistName: '音乐', songIndex: 1 };
  assert.equal(await service.playIndexedSong(loc, pm, '', '七里香'), null);
  assert.deepEqual(calls, [['interlude']]);
}));

test('executePlaySong does not reset playback or speak not-found TTS when failed interlude resumed previous queue', () => withHost(async () => {
  const { MusicCommandService } = load('../src/music/service.ts');
  const tts = [];
  let rev = 1;
  let resetCalled = false;
  const pm = {
    prepareForInterludeDecision: () => {},
    prepareForNewPlayback: () => { resetCalled = true; },
    getPlaybackRevision: () => rev,
    getStatus: () => ({ playlist_id: music.id, state: 'playing' }),
  };
  const service = Object.assign(Object.create(MusicCommandService.prototype), {
    cancelPendingResume: () => {},
    playlistManagerMap: { getOrCreate: async () => pm },
    configManager: { getConfig: async () => ({ search_priority: 'local_first', interrupt_tts_hint_enabled: false }) },
    executePlaySongLocalFirst: async () => { rev++; return null; },
    minaService: { stopPlay: async () => true, textToSpeech: async (_a, _d, text) => { tts.push(text); } },
  });
  assert.equal(await service.executePlaySong('七里香', account, speaker), null);
  assert.equal(resetCalled, false);
  assert.deepEqual(tts, []);
}));

test('standalone song request while idle plays directly in singlePlay mode instead of failing', () =>
  fixture(async ({ manager, pushes }) => {
    const { MusicCommandService } = load('../src/music/service.ts');
    const service = Object.assign(Object.create(MusicCommandService.prototype), {});
    assert.equal(manager.hasPlaylist(), false);
    assert.equal(await service.playStandaloneSong(INTERLUDE_SONG, manager), true);
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getCurrentSong().id, INTERLUDE_SONG.id);
    assert.equal(manager.getStatus().play_mode, 'singlePlay');
    assert.match(pushes.at(-1).url, /\/songs\/99\/play/);
  }));

test('interlude preserves original play_mode in device config and restores it on stop', () =>
  fixture(async ({ manager, config }) => {
    await config.updateDevice(account, speaker, { play_mode: 'random' });
    await manager.play(music.id, 0, 'random');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');

    const devDuring = (await config.getDevices(account)).find(d => d.device_id === speaker);
    assert.equal(devDuring.play_mode, 'random');

    await manager.stop(false);
    assert.equal(manager.getStatus().play_mode, 'random');
    const devAfter = (await config.getDevices(account)).find(d => d.device_id === speaker);
    assert.equal(devAfter.play_mode, 'random');
  }));

test('changing play mode during an interlude updates the return snapshot and survives stop/return', () =>
  fixture(async ({ manager, config }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.setPlayMode('loop');
    assert.equal(manager.getStatus().play_mode, 'loop');
    assert.equal(manager.getInterludeReturn().play_mode, 'loop');
    const devDuring = (await config.getDevices(account)).find(d => d.device_id === speaker);
    assert.equal(devDuring.play_mode, 'loop');
    assert.equal(JSON.parse(devDuring.interlude).return.play_mode, 'loop');

    await manager.advanceToNext();
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().play_mode, 'loop');
  }));

test('requesting the currently interluding song does not drop the frozen queue snapshot', () =>
  fixture(async ({ manager }) => {
    await manager.play(music.id, 0, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    assert.equal(manager.indexOfSameSongInQueue(INTERLUDE_SONG.title, INTERLUDE_SONG.artist), -1);
    assert.equal(await manager.beginInterlude(SONG_43, '点播：夜曲'), true);
    assert.equal(manager.isInInterlude(), true);
    assert.equal(manager.getStatus().playlist_name, '点播：夜曲');
    assert.equal(manager.getInterludeReturn().playlist_id, music.id);
  }));

test('order mode last-song interlude restores the original playlist into memory before stopping', () =>
  fixture(async ({ manager }) => {
    await manager.play(music.id, 2, 'order');
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.advanceToNext();
    assert.equal(manager.isInInterlude(), false);
    assert.equal(manager.getStatus().state, 'stopped');
    assert.equal(manager.getStatus().playlist_id, music.id);
    assert.equal(manager.getSongs().length, 3);
    assert.equal(manager.getCurrentSong().id, SONG_43.id);
  }));

test('reloaded random-mode interlude restores random_played indices after returning', () =>
  fixture(async ({ manager, config, service }) => {
    await config.updateDevice(account, speaker, { play_mode: 'random' });
    await manager.play(music.id, 0, 'random');
    manager.randomPlayed = new Set([0, 1]);
    await manager.beginInterlude(INTERLUDE_SONG, '点播：外歌');
    await manager.pause();

    const reloaded = new PlaylistManagerMap(service, new ConfigManager());
    try {
      const restored = await reloaded.getOrCreate(account, speaker);
      await restored.advanceToNext();
      assert.equal(restored.getStatus().playlist_id, music.id);
      assert.equal(restored.getStatus().play_mode, 'random');
      assert.ok(restored.randomPlayed.has(0));
      assert.ok(restored.randomPlayed.has(1));
    } finally {
      reloaded.cleanup();
    }
  }));
