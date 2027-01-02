// The circuits. Each one is a closed road plus the facts the world builder needs; the sights are in coast.js, alpine.js and desert.js.
export const MAPS = {
  coast: {
    id: 'coast', name: 'Coast Road', place: 'Mediterranean coast', blurb: 'Sea cliffs, a harbour town and a climb over the hills.', board: 'COAST RUN', time: 'sunset', dust: [.42, .33, .22], bounds: [-1010, 411, -1204, 1196],
    road: [ // x, height, z. Up the coast, through the town, over the hills and back down to the sea.
      [250, 3.0, -640], [268, 3.2, -440], [240, 4.2, -250], [262, 3.6, -60], [234, 4.4, 120], [256, 3.6, 300], [228, 3.4, 470], [160, 4.6, 600],
      [40, 7, 668], [-100, 9, 640], [-190, 11.5, 530], [-168, 15, 400], [-240, 20, 300], [-360, 27, 335], [-465, 34, 270], [-455, 41, 155], [-345, 46, 110],
      [-235, 50, 75], [-225, 49, -20], [-320, 46, -65], [-440, 43, -105], [-520, 38, -215], [-455, 31, -335], [-330, 25, -350], [-235, 20, -285], [-135, 15, -330],
      [-130, 12, -455], [-215, 10, -560], [-160, 8, -690], [0, 5.5, -760], [150, 4, -750],
    ],
    town: [[135, 625], [-182, 445]],
    spots: { festival: [20, 330], gallery: [[250, 30], [240, 165]], beach: [[250, 340], [205, 540]], bridge: [[-335, -70], [-445, -107]], climb: [[-168, 400], [-225, -20]], descent: [[-520, -215], [-215, -560]] },
  },
  alpine: {
    id: 'alpine', name: 'Alpine Pass', place: 'High Alps, winter', blurb: 'A frozen lake, a chalet village, hairpins and a tunnel under the peak.', board: 'ALPINE PASS', neon: [['GASTHOF', '#ffb347'], ['SKI BAR', '#35d6ff'], ['HOTEL', '#ff3b6b'], ['FONDUE', '#ffd23e'], ['KONDITOREI', '#ff8a5c'], ['SPORT', '#4dff8f'], ['STUBE', '#ff5a2c'], ['APOTHEKE', '#40ffa0']], time: 'day', dust: [.86, .90, .96], bounds: [-900, 620, -1010, 830],
    road: [ // Along the lake, through the village, up the hairpins, under the summit, over the gorge and back to the shore.
      [150, 4, -440], [122, 4, -300], [104, 4, -150], [116, 4.5, 10], [100, 5.5, 160], [52, 8, 296], [-46, 12.5, 378], [-160, 17.5, 408], [-284, 24, 388], [-386, 31, 318], [-420, 38, 214], [-352, 44, 146],
      [-236, 50, 166], [-124, 56, 176], [-66, 61, 112], [-118, 66, 42], [-236, 72, 40], [-356, 78, 34], [-436, 83, -44], [-392, 88, -128], [-276, 92, -132], [-164, 93, -138], [-104, 91, -214], [-160, 87, -300],
      [-282, 79, -326], [-404, 69, -366], [-462, 58, -474], [-398, 47, -576], [-274, 37, -596], [-152, 28, -612], [-34, 18, -676], [78, 9, -668], [144, 5, -570],
    ],
    town: [[46, 300], [-250, 397]],
    spots: { festival: [20, 330], tunnel: [[-172, -304], [-330, -338]], bridge: [[-300, -596], [-185, -606]], climb: [[-386, 318], [-104, -214]], lake: [[150, -440], [100, 160]] },
  },
  desert: {
    id: 'desert', name: 'Red Canyon', place: 'High desert', blurb: 'Flat-out straights, a motel strip and a road between red walls.', board: 'RED CANYON', neon: [['MOTEL', '#ff3b6b'], ['DINER', '#35d6ff'], ['CACTUS BAR', '#4dff8f'], ['VACANCY', '#ff5a2c'], ['GARAGE', '#ffe14d'], ['TACOS', '#ff8a5c'], ['OPEN 24H', '#40ffd0'], ['SALOON', '#ffb347'], ['ICE COLD', '#5bb0ff']], time: 'day', dust: [.62, .36, .21], bounds: [-930, 690, -1000, 860],
    road: [ // Across the flats, past the motels, into the canyon, under the arch and out along the mesas.
      [330, 4, -500], [338, 4, -300], [326, 5, -100], [334, 6, 100], [308, 7.5, 270], [226, 9, 400], [104, 10, 462], [-44, 11, 474], [-186, 13, 452], [-300, 17, 384], [-352, 21, 280], [-334, 25, 172],
      [-262, 28, 92], [-256, 31, -6], [-330, 34, -76], [-446, 36, -116], [-534, 36, -206], [-540, 33, -332], [-452, 29, -412], [-336, 25, -398], [-236, 21, -338], [-132, 17.5, -352], [-78, 15, -450], [-96, 12.5, -566],
      [-36, 10, -668], [84, 7, -706], [214, 5, -690], [302, 4, -616],
    ],
    town: [[212, 408], [-150, 460]],
    spots: { festival: [20, 330], canyon: [[-330, 340], [-500, -150]], arch: [[-252, 30], [-262, -20]], flats: [[338, -300], [330, 120]], mesa: [[-540, -332], [-132, -352]] },
  },
};
export const MAP_LIST = Object.values(MAPS);
