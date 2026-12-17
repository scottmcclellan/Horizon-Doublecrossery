// Generated mechanically from the web game-data.json (no JSON import in the Horizon runtime).
export const RAW_GAME_DATA = {
  "defaults": {
    "start": 14,
    "housePrice": 4,
    "houseBonus": 0,
    "houses": true,
    "price2": 3,
    "rent2": 3,
    "price3": 2,
    "rent3": 2,
    "price1": 3,
    "rent1": 4,
    "dice": 2,
    "maxRounds": 30,
    "boardLen": 0,
    "doubles": false,
    "bots": 3,
    "watch": false,
    "layaway": true,
    "refund": true,
    "favor": true,
    "siege": true,
    "moveCost": 2,
    "tribute": 1,
    "revengeBonus": 1,
    "siegeFee": 1
  },
  "boardLenByPlayers": {
    "2": 20,
    "3": 20,
    "4": 20,
    "5": 24,
    "6": 28
  },
  "suddenDeath": {
    "setsByBoardLen": {
      "20": 5,
      "24": 6,
      "28": 6
    }
  },
  "sideCardCap": 5,
  "ui": {
    "goldDangerTollMultiple": 1,
    "goldWarnTollMultiple": 2,
    "buildPopupMs": 5000,
    "buildPopup": {
      "title": "{who} added {a} {piece}",
      "landedTitle": "{who} landed on {space} and added {a} {piece}",
      "castleDoes": "Adds {bonus} to the {toll} on {space} and +{def} to the set’s defense rolls (once per set). It can’t attack.",
      "unitDoes": "Adds +{bonus} to attack and defense rolls for the {set}. Extra {pieces} add no more, but each is a spare life: a doublecrossery or a lost fight takes one {piece} instead of the whole set.",
      "hint": "Tap to continue"
    }
  },
  "thief": {
    "steal": 2
  },
  "castle": {
    "price": 3,
    "tollBonus": 1,
    "defense": 1,
    "defenseMaxCounted": 1
  },
  "engine": {
    "dealTries": 50,
    "starterTries": 400,
    "starterAdjacencyShare": 0.4,
    "starterMinSideSpaces": 2,
    "starterMaxSideShare": 0.2,
    "starterSideFreeLead": 3,
    "starterSetShare": 0.35,
    "dieSides": 6,
    "bribeRaiseMin": 1,
    "bribeSurchargePerSet": 1,
    "bribeMinCoinsLeft": 1,
    "bribeMaxOverMin": 2,
    "reinforcementAttackBonus": 2,
    "reinforcementMaxCounted": 1,
    "siegeMinCoinsLeft": 2
  },
  "sets": {
    "brown": {
      "color": "#8A5A32",
      "size": 2
    },
    "lblue": {
      "color": "#7CC6E6",
      "size": 3
    },
    "pink": {
      "color": "#D9559B",
      "size": 3
    },
    "orange": {
      "color": "#EE8A2A",
      "size": 3
    },
    "red": {
      "color": "#D63B33",
      "size": 3
    },
    "yellow": {
      "color": "#F2D02E",
      "size": 3
    },
    "green": {
      "color": "#2E9B5B",
      "size": 3
    },
    "dblue": {
      "color": "#2B4FA8",
      "size": 2
    },
    "teal": {
      "color": "#12958F",
      "size": 2
    },
    "gray": {
      "color": "#7D8A90",
      "size": 2
    },
    "purple": {
      "color": "#7B4FC9",
      "size": 3
    },
    "lime": {
      "color": "#9BC53D",
      "size": 3
    },
    "maroon": {
      "color": "#7A1F2B",
      "size": 2
    },
    "sand": {
      "color": "#D4B483",
      "size": 3
    },
    "olive": {
      "color": "#707A2E",
      "size": 3
    },
    "s1": {
      "color": "#2EC4B6",
      "size": 1
    },
    "s2": {
      "color": "#F5F5F5",
      "size": 1
    }
  },
  "sideDeck": [
    {
      "t": "lucky",
      "amt": 1,
      "k": 0
    },
    {
      "t": "lucky",
      "amt": 1,
      "k": 1
    },
    {
      "t": "lucky",
      "amt": 2,
      "k": 2
    },
    {
      "t": "tough",
      "amt": 1,
      "k": 0
    },
    {
      "t": "thief",
      "k": 0
    },
    {
      "t": "tough",
      "amt": 2,
      "k": 2
    },
    {
      "t": "tribute",
      "k": 0
    },
    {
      "t": "swing",
      "k": 0
    },
    {
      "t": "swing",
      "k": 1
    },
    {
      "t": "move",
      "dir": -1,
      "k": 0
    }
  ],
  "personas": {
    "bold": {
      "label": "Bold",
      "buyReserveShareOfStart": 0,
      "maxBribeOverPrice": 3,
      "minSiegeWinChance": 0.4,
      "leaderBias": 0.8,
      "cashKeptAfterReinforcing": 1
    },
    "balanced": {
      "label": "Balanced",
      "buyReserveShareOfStart": 0.2,
      "maxBribeOverPrice": 2,
      "minSiegeWinChance": 0.5,
      "leaderBias": 0,
      "cashKeptAfterReinforcing": 2
    },
    "careful": {
      "label": "Careful",
      "buyReserveShareOfStart": 0.25,
      "maxBribeOverPrice": 2,
      "minSiegeWinChance": 0.55,
      "leaderBias": 0.7,
      "cashKeptAfterReinforcing": 2
    },
    "cautious": {
      "label": "Cautious",
      "buyReserveShareOfStart": 0.25,
      "maxBribeOverPrice": 2,
      "minSiegeWinChance": 0.6,
      "leaderBias": 0.6,
      "cashKeptAfterReinforcing": 3
    },
    "warlord": {
      "label": "Warlord",
      "buyReserveShareOfStart": 0.2,
      "maxBribeOverPrice": 1,
      "minSiegeWinChance": 0.3,
      "leaderBias": 1,
      "cashKeptAfterReinforcing": 1
    }
  },
  "aiSeats": {
    "strategyPersonas": {
      "rusher": "bold",
      "saboteur": "warlord",
      "hoarder": "cautious",
      "opportunist": "balanced"
    },
    "pacing": {
      "actionThinkMs": 650,
      "promptThinkMs": 325,
      "thinkMaxMs": 1000,
      "presentedWatchdogMs": 15000,
      "jitter": 0.2,
      "presentationShare": 1,
      "presentationCapMs": 9000,
      "spectatorThinkShare": 0.5,
      "spectatorPresentationShare": 0.6,
      "retryMs": 400,
      "maxConsecutiveFailures": 5
    }
  },
  "turnTimer": {
    "defaultSeconds": 30,
    "minSeconds": 0,
    "maxSeconds": 120,
    "presentationShare": 1,
    "presentationCapMs": 9000,
    "warnAtMs": 10000,
    "urgentAtMs": 3000,
    "retryMs": 400,
    "maxConsecutiveFailures": 5,
    "nudgeAfterMs": [
      1500,
      5000
    ],
    "nudgeMinIntervalMs": 1000,
    "defaults": {
      "await_action": "roll",
      "await_roll": "roll",
      "bribe": "pass",
      "buy": "pass",
      "reinforce": "pass",
      "move_choice": "move",
      "swing": "forward",
      "thief": "mostSets"
    }
  },
  "resultHold": {
    "hostRecapFallbackMs": 28000
  },
  "odds": {
    "rollouts": 60,
    "maxTurnsPerRollout": 3000,
    "sliceMs": 10,
    "finalRoundHalfStep": 0.5
  },
  "botSeats": [
    {
      "seat": 0,
      "persona": "balanced",
      "names": {
        "dungeon": "Bram",
        "pirates": "Redbeard",
        "gangs": "Bill"
      }
    },
    {
      "seat": 1,
      "persona": "bold",
      "names": {
        "dungeon": "Alys",
        "pirates": "Anne",
        "gangs": "Mose"
      }
    },
    {
      "seat": 2,
      "persona": "careful",
      "names": {
        "dungeon": "Corvin",
        "pirates": "Silas",
        "gangs": "Lizzie"
      }
    },
    {
      "seat": 3,
      "persona": "warlord",
      "names": {
        "dungeon": "Mags",
        "pirates": "Morgan",
        "gangs": "Johnny"
      }
    },
    {
      "seat": 4,
      "persona": "cautious",
      "names": {
        "dungeon": "Thorn",
        "pirates": "Quill",
        "gangs": "Sadie"
      }
    }
  ],
  "playerColors": [
    "#F49D37",
    "#3A86FF",
    "#9B5DE5",
    "#06A77D",
    "#E4572E",
    "#FF5D8F"
  ],
  "editions": {
    "dungeon": {
      "label": "Dungeons",
      "tagline": "Bribe the monsters. Collect the toll. Lay siege. Don’t roll doubles.",
      "money": "gold",
      "moneyPrefix": "",
      "moneySuffix": "g",
      "tollWord": "toll",
      "boardWord": "dungeon",
      "unit": "ogre",
      "unitPlural": "ogres",
      "unitIcon": "👹",
      "castle": "castle",
      "castleIcon": "🏰",
      "attackName": "Siege",
      "attackVerb": "besiege",
      "knockoutRule": "If you can’t pay, you’re slain and out of the game.",
      "boardCaptions": [
        "The deepest chamber: turn back ↷",
        "↑ Enter the dungeon",
        "Climb back out ↓"
      ],
      "lucky": {
        "name": "Treasure",
        "bigName": "Treasure Trove",
        "flavor": [
          "Pried open a chest of coins",
          "Looted a fallen adventurer",
          "A grateful ghost paid you",
          "Pried a gem from a statue",
          "Outwitted a sphinx",
          "Found a forgotten coin purse"
        ]
      },
      "tough": {
        "name": "Trap",
        "bigName": "Deathtrap",
        "flavor": [
          "Stepped on a pressure plate",
          "Paid a healer to cure poison",
          "Your torch died and you hired a guide",
          "A mimic bit you",
          "Fell into a spike pit",
          "A goblin picked your pocket"
        ]
      },
      "thief": {
        "name": "Thief"
      },
      "tribute": {
        "name": "Tribute",
        "flavor": [
          "Spread a rumor about a pet dragon",
          "Claimed a goblin king’s throne"
        ]
      },
      "swing": {
        "name": "Chain Swing",
        "text": "grab the chain and swing whichever way you like",
        "across": "Over the pit",
        "acrossText": "or leap the chain clear across the dungeon"
      },
      "move": {
        "ahead": "Rope Bridge",
        "back": "Cave-in",
        "aheadText": "risk the rickety bridge or pay a guide to lead you around",
        "backText": "rubble blocks the way, so back up or pay to dig through"
      },
      "sets": {
        "brown": {
          "name": "Wyrm’s Lair",
          "tiles": [
            "Hoard Chamber",
            "Scorched Hall"
          ]
        },
        "dblue": {
          "name": "Lich’s Crypt",
          "tiles": [
            "Bone Throne",
            "Soul Vault"
          ]
        },
        "teal": {
          "name": "Basilisk Den",
          "tiles": [
            "Stone Garden",
            "Serpent Pit"
          ]
        },
        "gray": {
          "name": "Wraith Crossing",
          "tiles": [
            "Chasm Bridge",
            "Toll Gate"
          ]
        },
        "lblue": {
          "name": "Goblin Warrens",
          "tiles": [
            "Mud Tunnels",
            "Goblin Pit",
            "Junk Heap"
          ]
        },
        "pink": {
          "name": "Spider Nest",
          "tiles": [
            "Webbed Hall",
            "Egg Chamber",
            "Silk Shaft"
          ]
        },
        "orange": {
          "name": "Kobold Mines",
          "tiles": [
            "Ore Shaft",
            "Mine Cart",
            "Lamp Room"
          ]
        },
        "red": {
          "name": "Orc Barracks",
          "tiles": [
            "Mess Hall",
            "War Room",
            "Fighting Pit"
          ]
        },
        "yellow": {
          "name": "Minotaur Labyrinth",
          "tiles": [
            "Maze Gate",
            "Bull’s Hall",
            "Horned Throne"
          ]
        },
        "green": {
          "name": "Slime Pools",
          "tiles": [
            "Ooze Pit",
            "Green Grotto",
            "Drip Cave"
          ]
        },
        "purple": {
          "name": "Cultist Chapel",
          "tiles": [
            "Candle Nave",
            "Ritual Circle",
            "Crypt Stairs"
          ]
        },
        "lime": {
          "name": "Mushroom Grove",
          "tiles": [
            "Spore Field",
            "Fungal Arch",
            "Glowcap Den"
          ]
        },
        "maroon": {
          "name": "Vampire Crypt",
          "tiles": [
            "Coffin Hall",
            "Blood Fountain"
          ]
        },
        "sand": {
          "name": "Skeleton Catacombs",
          "tiles": [
            "Ossuary",
            "Bone Stacks",
            "Catacomb Stairs"
          ]
        },
        "olive": {
          "name": "Dark Elf Enclave",
          "tiles": [
            "Poison Garden",
            "Shadow Court",
            "Assassin’s Gate"
          ]
        },
        "s1": {
          "name": "Wizard’s Tower",
          "tiles": [
            "Wizard’s Tower"
          ]
        },
        "s2": {
          "name": "Forgotten Shrine",
          "tiles": [
            "Forgotten Shrine"
          ]
        }
      }
    },
    "pirates": {
      "label": "Pirates",
      "tagline": "Bribe the harbor masters. Collect the fees. Raid the coast. Don’t roll doubles.",
      "money": "gold",
      "moneyPrefix": "",
      "moneySuffix": "g",
      "tollWord": "toll",
      "boardWord": "island chain",
      "unit": "cannon",
      "unitPlural": "cannons",
      "unitIcon": "💣",
      "castle": "fort",
      "castleIcon": "🏯",
      "attackName": "Raid",
      "attackVerb": "raid",
      "knockoutRule": "If you can’t pay, you walk the plank and you’re out of the game.",
      "boardCaptions": [
        "Edge of the map: come about ↷",
        "↑ Set sail from port",
        "Sail back to port ↓"
      ],
      "lucky": {
        "name": "Buried Treasure",
        "bigName": "Pirate Hoard",
        "flavor": [
          "Dug up a chest of doubloons",
          "Plundered a merchant ship",
          "Won at dice in the tavern",
          "Your parrot found loot",
          "Sold a fake map to a fool",
          "Fished a purse from the shallows"
        ]
      },
      "tough": {
        "name": "Storm",
        "bigName": "Hurricane",
        "flavor": [
          "A storm tore your sails",
          "Paid off a grumbling crew",
          "Rats got into the hardtack",
          "Ran aground on a sandbar",
          "Paid the Navy’s port tax",
          "Lost your hat overboard"
        ]
      },
      "thief": {
        "name": "Pickpocket"
      },
      "tribute": {
        "name": "Spoils",
        "flavor": [
          "Took a cut of the fleet’s spoils",
          "Sold peeks at the only treasure map"
        ]
      },
      "swing": {
        "name": "Rope Swing",
        "text": "grab a line and swing fore or aft",
        "across": "Across the deck",
        "acrossText": "or swing a line clear across the deck"
      },
      "move": {
        "ahead": "Tailwind",
        "back": "Headwind",
        "aheadText": "ride the wind or pay the crew to hold course",
        "backText": "the wind turns on you, so drift back or pay the crew to row"
      },
      "sets": {
        "brown": {
          "name": "Skull Fortress",
          "tiles": [
            "Cannon Wall",
            "Captain’s Keep"
          ]
        },
        "dblue": {
          "name": "Kraken’s Reef",
          "tiles": [
            "Ink Lagoon",
            "Tentacle Rocks"
          ]
        },
        "teal": {
          "name": "Navy Harbor",
          "tiles": [
            "Admiral’s Dock",
            "Customs Pier"
          ]
        },
        "gray": {
          "name": "Ghost Ship Graveyard",
          "tiles": [
            "Wreck Cove",
            "Fog Bank"
          ]
        },
        "lblue": {
          "name": "Coral Shallows",
          "tiles": [
            "Reef Pass",
            "Pearl Beds",
            "Clam Flats"
          ]
        },
        "pink": {
          "name": "Mermaid Lagoon",
          "tiles": [
            "Siren Rock",
            "Shell Grotto",
            "Moon Pool"
          ]
        },
        "orange": {
          "name": "Parrot Isles",
          "tiles": [
            "Palm Cove",
            "Banana Port",
            "Parrot Perch"
          ]
        },
        "red": {
          "name": "Smugglers’ Coves",
          "tiles": [
            "Rum Cave",
            "Hidden Dock",
            "Lantern Point"
          ]
        },
        "yellow": {
          "name": "Gold Coast",
          "tiles": [
            "Doubloon Beach",
            "Sun Fort",
            "Treasure Inlet"
          ]
        },
        "green": {
          "name": "Jungle Isle",
          "tiles": [
            "Vine Bridge",
            "Temple Ruins",
            "Waterfall Camp"
          ]
        },
        "purple": {
          "name": "Witch’s Bayou",
          "tiles": [
            "Witch Hut",
            "Swamp Shrine",
            "Bone Dock"
          ]
        },
        "lime": {
          "name": "Turtle Atoll",
          "tiles": [
            "Sandbar",
            "Nesting Beach",
            "Lookout Palm"
          ]
        },
        "maroon": {
          "name": "Red Tide Fort",
          "tiles": [
            "Powder Room",
            "Flag Tower"
          ]
        },
        "sand": {
          "name": "Desert Isle",
          "tiles": [
            "Dune Ridge",
            "Castaway Camp",
            "Dry Well"
          ]
        },
        "olive": {
          "name": "Mangrove Maze",
          "tiles": [
            "Root Channel",
            "Croc Creek",
            "Heron Nest"
          ]
        },
        "s1": {
          "name": "Sunken Galleon",
          "tiles": [
            "Sunken Galleon"
          ]
        },
        "s2": {
          "name": "Treasure Cave",
          "tiles": [
            "Treasure Cave"
          ]
        }
      }
    },
    "gangs": {
      "label": "Gangs",
      "tagline": "Bribe the aldermen. Collect the fees. Fight for turf. Don’t roll doubles.",
      "money": "cash",
      "moneyPrefix": "$",
      "moneySuffix": "",
      "tollWord": "fee",
      "boardWord": "neighborhood",
      "unit": "tommy gun",
      "unitPlural": "tommy guns",
      "unitIcon": "💥",
      "castle": "safehouse",
      "castleIcon": "🏠",
      "attackName": "Turf war",
      "attackVerb": "start a turf war with",
      "knockoutRule": "If you can’t pay, you end up in the East River and you’re out of the game.",
      "boardCaptions": [
        "End of the street: turn back ↷",
        "↑ Start at Paradise Square",
        "Back to the Square ↓"
      ],
      "lucky": {
        "name": "Score",
        "bigName": "Big Score",
        "flavor": [
          "Won big at faro",
          "Fenced a gold watch",
          "An alderman paid for your vote",
          "Collected a gambling debt",
          "Found a purse in the gutter",
          "A ward boss slipped you cash"
        ]
      },
      "tough": {
        "name": "Shakedown",
        "bigName": "Police Raid",
        "flavor": [
          "Paid off a crooked cop",
          "Bailed a friend out of the Tombs",
          "Lost at the dog fights",
          "Your saloon got raided",
          "Paid a doctor after a brawl",
          "Got pickpocketed on the Bowery"
        ]
      },
      "thief": {
        "name": "Pickpocket"
      },
      "tribute": {
        "name": "Kickback",
        "flavor": [
          "Every crew on the street kicked back",
          "Got named the ward boss’s collector"
        ]
      },
      "swing": {
        "name": "Saloon Doors",
        "text": "the doors swing both ways, and so can you",
        "across": "Across the floor",
        "acrossText": "or bust straight through to the far side of the floor"
      },
      "move": {
        "ahead": "Shortcut",
        "back": "Beat Cop",
        "aheadText": "cut through the alley or pay a lookout to keep you on the main street",
        "backText": "a cop is walking the beat, so double back or slip him a bribe"
      },
      "sets": {
        "brown": {
          "name": "Bowery Boys",
          "tiles": [
            "Bowery Theatre",
            "Chatham Square"
          ]
        },
        "dblue": {
          "name": "Dead Rabbits",
          "tiles": [
            "Paradise Square",
            "Old Brewery"
          ]
        },
        "teal": {
          "name": "Daybreak Boys",
          "tiles": [
            "Water Street Docks",
            "Corlears Hook"
          ]
        },
        "gray": {
          "name": "Tammany Hall",
          "tiles": [
            "Ward Office",
            "Ballot Box"
          ]
        },
        "lblue": {
          "name": "Shirt Tails",
          "tiles": [
            "Mott Street",
            "Bayard Street",
            "Pell Street"
          ]
        },
        "pink": {
          "name": "Plug Uglies",
          "tiles": [
            "Cross Street",
            "Anthony Street",
            "Little Water Street"
          ]
        },
        "orange": {
          "name": "Roach Guards",
          "tiles": [
            "Orange Street",
            "Cow Bay",
            "Bottle Alley"
          ]
        },
        "red": {
          "name": "Forty Thieves",
          "tiles": [
            "Centre Street",
            "Grocery Saloon",
            "Pawn Shop"
          ]
        },
        "yellow": {
          "name": "Chichesters",
          "tiles": [
            "Mulberry Bend",
            "Bandits’ Roost",
            "Ragpickers’ Row"
          ]
        },
        "green": {
          "name": "Kerryonians",
          "tiles": [
            "Worth Street",
            "Leonard Street",
            "Tenement Row"
          ]
        },
        "purple": {
          "name": "Slaughter Houses",
          "tiles": [
            "Butcher’s Row",
            "Tannery",
            "Cattle Pens"
          ]
        },
        "lime": {
          "name": "Swamp Angels",
          "tiles": [
            "Sewer Tunnels",
            "River Shanties",
            "Mud Flats"
          ]
        },
        "maroon": {
          "name": "Atlantic Guards",
          "tiles": [
            "Elizabeth Street",
            "Canal Street"
          ]
        },
        "sand": {
          "name": "True Blue Americans",
          "tiles": [
            "Grand Street",
            "Hester Street",
            "Walker Street"
          ]
        },
        "olive": {
          "name": "Whyos",
          "tiles": [
            "Doyers Street",
            "Rag Shop",
            "Dance Hall"
          ]
        },
        "s1": {
          "name": "The Tombs",
          "tiles": [
            "The Tombs"
          ]
        },
        "s2": {
          "name": "Fulton Fish Market",
          "tiles": [
            "Fulton Fish Market"
          ]
        }
      }
    }
  },
  "achievements": [
    {
      "id": "comeback",
      "icon": "🔥",
      "name": "Comeback Kid",
      "description": "Win after your chances fell below 20%."
    },
    {
      "id": "odds",
      "icon": "🌠",
      "name": "Against All Odds",
      "description": "Win after your chances fell to 5% or lower while you were down to your last 2 coins."
    },
    {
      "id": "deadman",
      "icon": "🧟",
      "name": "Back from the Dead",
      "description": "Win after your chances sat at about 1% for 2 or more rounds in a row."
    },
    {
      "id": "jaws",
      "icon": "🫠",
      "name": "Jaws of Victory",
      "description": "Lose after your chances reached 95% or higher."
    },
    {
      "id": "bribed",
      "icon": "💸",
      "name": "Bribed to Death",
      "description": "Get knocked out before the bribe phase even ends."
    },
    {
      "id": "overextended",
      "icon": "😵",
      "name": "Overextended",
      "description": "Win sets in the bribe phase, then get knocked out on your very first roll after it ends."
    },
    {
      "id": "dominator",
      "icon": "👑",
      "name": "Dominator",
      "description": "Win while favored every round from round 5 on."
    },
    {
      "id": "untouchable",
      "icon": "🛡️",
      "name": "Untouchable",
      "description": "Win without ever losing a set."
    },
    {
      "id": "blitz",
      "icon": "⚡",
      "name": "Blitz",
      "description": "Win by knockout in 12 rounds or fewer."
    },
    {
      "id": "lastgasp",
      "icon": "😅",
      "name": "Last Gasp",
      "description": "Win with 3 coins or fewer left."
    },
    {
      "id": "tycoon",
      "icon": "🏰",
      "name": "Tycoon",
      "description": "Win while owning 5 or more sets."
    },
    {
      "id": "warlord",
      "icon": "⚔️",
      "name": "Warlord",
      "description": "Win 3 attacks in one game."
    },
    {
      "id": "ironwall",
      "icon": "🧱",
      "name": "Iron Wall",
      "description": "Hold off 3 attacks in one game."
    },
    {
      "id": "revenge",
      "icon": "🗡️",
      "name": "Sweet Revenge",
      "description": "Take back a set that was captured from you."
    },
    {
      "id": "baron",
      "icon": "💰",
      "name": "Bribe Baron",
      "description": "Win 3 or more sets in the bribe phase."
    },
    {
      "id": "saved",
      "icon": "🍀",
      "name": "Saved by the Guard",
      "description": "Have a reinforcement absorb a doublecrossery."
    },
    {
      "id": "tugofwar",
      "icon": "🪢",
      "name": "Tug of War",
      "description": "Capture the same set twice in one game."
    },
    {
      "id": "contested",
      "icon": "🏴",
      "name": "Hotly Contested",
      "description": "Finish holding a set that changed hands 3 or more times."
    },
    {
      "id": "feud",
      "icon": "🩸",
      "name": "Blood Feud",
      "description": "Take revenge twice in one game."
    },
    {
      "id": "grudge",
      "icon": "🔁",
      "name": "Grudge Match",
      "description": "Take revenge 3 times in one game."
    },
    {
      "id": "foreverwar",
      "icon": "♾️",
      "name": "Forever War",
      "description": "Finish holding a set that changed hands 5 or more times."
    },
    {
      "id": "nemesis",
      "icon": "🏆",
      "name": "Nemesis",
      "description": "Capture the same set 5 times in one game."
    },
    {
      "id": "conqueror",
      "icon": "🗺️",
      "name": "Conqueror",
      "description": "Win 5 attacks in one game."
    },
    {
      "id": "fortress",
      "icon": "🏯",
      "name": "Fortress",
      "description": "Hold off 4 attacks in one game."
    },
    {
      "id": "hattrick",
      "icon": "🎩",
      "name": "Hat Trick",
      "description": "Knock out 3 players yourself in one game."
    },
    {
      "id": "highway",
      "icon": "🛣️",
      "name": "Highway Robbery",
      "description": "Collect 15 tolls in one game."
    },
    {
      "id": "army",
      "icon": "🪖",
      "name": "Standing Army",
      "description": "Add 5 reinforcements in one game."
    },
    {
      "id": "luckyrun",
      "icon": "🎲",
      "name": "Lucky Streak",
      "description": "Land on {lucky} chambers 3 times in one game."
    },
    {
      "id": "rags",
      "icon": "🌱",
      "name": "Rags to Riches",
      "description": "Win after leaving the bribe phase with no sets."
    },
    {
      "id": "bridesmaid",
      "icon": "💐",
      "name": "Always the Bridesmaid",
      "description": "Bribe for 3 or more sets and get outbribed on every one."
    },
    {
      "id": "poacher",
      "icon": "🦊",
      "name": "Poacher",
      "description": "Win 2 or more sets in the bribe phase, every one by topping someone else’s bribe."
    },
    {
      "id": "bidwar",
      "icon": "🔨",
      "name": "Bidding War",
      "description": "Win a set in the bribe phase after 3 or more bribes were placed on it."
    },
    {
      "id": "nocompetition",
      "icon": "🤫",
      "name": "No Competition",
      "description": "Win 3 sets in the bribe phase that nobody else bribed for."
    },
    {
      "id": "island",
      "icon": "🏝️",
      "name": "Island Kingdom",
      "description": "Hold a set from the bribe phase to the end without an enemy set ever touching it."
    },
    {
      "id": "stars",
      "icon": "⭐",
      "name": "Star Power",
      "description": "Finish owning both ★ single chambers."
    },
    {
      "id": "collection",
      "icon": "🎴",
      "name": "Full Collection",
      "description": "Finish owning a ★ single, a pair and a set of 3."
    },
    {
      "id": "block",
      "icon": "🏘️",
      "name": "Block Party",
      "description": "Finish owning 4 sets that all connect to each other."
    },
    {
      "id": "wire",
      "icon": "⏱️",
      "name": "Down to the Wire",
      "description": "Win on net worth when the round limit is reached."
    },
    {
      "id": "trophy",
      "icon": "🥉",
      "name": "Participation Trophy",
      "description": "Survive to the round limit, but finish with the lowest net worth."
    },
    {
      "id": "cursed",
      "icon": "💀",
      "name": "Twice Cursed",
      "description": "Suffer doublecrossery twice in one game."
    },
    {
      "id": "jinxed",
      "icon": "🐈‍⬛",
      "name": "Jinxed",
      "description": "Land on {tough} chambers 3 times in one game."
    },
    {
      "id": "landlord",
      "icon": "🏦",
      "name": "Landlord",
      "description": "Collect more {rent} money than anyone else (at least 15)."
    },
    {
      "id": "customer",
      "icon": "🧾",
      "name": "Best Customer",
      "description": "Pay more {rent} money than anyone else (at least 15)."
    },
    {
      "id": "ropes",
      "icon": "🎓",
      "name": "Learned the Ropes",
      "description": "Finish the tutorial."
    }
  ]
};
