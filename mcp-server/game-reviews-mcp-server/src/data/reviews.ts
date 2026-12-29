// Fictional sample data for learning purposes. The ratings and texts are made
// up: they are not verified ratings or quotes from any real review platform.
// The game names match the game-mcp-server catalogue exactly, so the two
// servers' results can be combined.
export type GameReview = {
    readonly gameName: string
    // Sample rating from 0 to 10, with at most one decimal.
    readonly rating: number
    readonly pros: readonly string[]
    readonly cons: readonly string[]
    readonly summary: string
}

export const RATING_MIN = 0
export const RATING_MAX = 10

// Grouped by the catalogue's genres. 24 games.
export const REVIEWS: readonly GameReview[] = [
    // RPG
    {
        gameName: "Baldur's Gate 3",
        rating: 9.5,
        pros: ['Storytelling', 'Character customization', 'Meaningful choices'],
        cons: ['Complex combat mechanics', 'Long playtime'],
        summary: 'A story-driven RPG with extensive player choices.',
    },
    {
        gameName: 'The Witcher 3',
        rating: 9.3,
        pros: ['Memorable side quests', 'Large open world', 'Strong characters'],
        cons: ['Clunky early combat'],
        summary: 'An open-world RPG known for its quests and characters.',
    },
    {
        gameName: 'Skyrim',
        rating: 8.6,
        pros: ['Freedom to explore', 'Modding support'],
        cons: ['Shallow main story', 'Dated visuals'],
        summary: 'A sandbox-style fantasy RPG built around exploration.',
    },
    {
        gameName: 'Elden Ring',
        rating: 9.4,
        pros: ['Open-world exploration', 'Boss design', 'Build variety'],
        cons: ['High difficulty', 'Little guidance'],
        summary: 'A challenging open-world action RPG that rewards curiosity.',
    },
    {
        gameName: 'Disco Elysium',
        rating: 9.1,
        pros: ['Writing', 'Dialogue-driven skill system'],
        cons: ['No traditional combat', 'A lot of reading'],
        summary: 'A detective RPG where conversations replace combat.',
    },

    // Puzzle
    {
        gameName: 'Portal 2',
        rating: 9.6,
        pros: ['Clever puzzles', 'Humor', 'Co-op mode'],
        cons: ['Short campaign'],
        summary: 'A physics puzzle game with sharp writing and a co-op campaign.',
    },
    {
        gameName: 'The Witness',
        rating: 8.7,
        pros: ['Puzzle variety', 'Beautiful island'],
        cons: ['Can feel obscure', 'Minimal story'],
        summary: 'A line-puzzle game that teaches its rules without words.',
    },
    {
        gameName: 'Tetris Effect: Connected',
        rating: 9.0,
        pros: ['Audiovisual presentation', 'Multiplayer modes'],
        cons: ['Familiar core gameplay'],
        summary: 'Classic block puzzles with music and visuals that react to play.',
    },
    {
        gameName: 'Baba Is You',
        rating: 9.0,
        pros: ['Original rule-changing mechanic', 'Many levels'],
        cons: ['Steep difficulty later on'],
        summary: 'A puzzle game where pushing words changes the rules of each level.',
    },
    {
        gameName: 'The Talos Principle 2',
        rating: 8.8,
        pros: ['Thoughtful puzzles', 'Philosophical story'],
        cons: ['Slow pacing at times'],
        summary: 'A first-person puzzle game that mixes logic with philosophy.',
    },

    // Roguelike
    {
        gameName: 'Hades',
        rating: 9.4,
        pros: ['Fast combat', 'Story that progresses between runs'],
        cons: ['Repetitive for some players'],
        summary: 'An action roguelike where every escape attempt advances the story.',
    },
    {
        gameName: 'Slay the Spire',
        rating: 9.2,
        pros: ['Deck-building depth', 'High replay value'],
        cons: ['Simple visuals'],
        summary: 'A deck-building roguelike with many viable strategies.',
    },
    {
        gameName: 'Balatro',
        rating: 9.0,
        pros: ['Addictive scoring combos', 'Easy to learn'],
        cons: ['Runs depend on luck'],
        summary: 'A poker-inspired roguelike about building big scoring combos.',
    },

    // Strategy
    {
        gameName: 'Civilization VI',
        rating: 8.8,
        pros: ['Deep turn-based strategy', 'Many civilizations'],
        cons: ['Slow late game', 'Weak AI'],
        summary: 'A turn-based strategy game about building an empire over history.',
    },
    {
        gameName: 'XCOM 2',
        rating: 8.9,
        pros: ['Tense tactical combat', 'Squad customization'],
        cons: ['Unforgiving randomness'],
        summary: 'A tactical strategy game about leading a resistance squad.',
    },
    {
        gameName: 'Into the Breach',
        rating: 9.0,
        pros: ['Short, focused battles', 'Perfect information'],
        cons: ['Small amount of content'],
        summary: 'A compact tactics game where every enemy move is shown in advance.',
    },

    // Adventure
    {
        gameName: 'Outer Wilds',
        rating: 9.3,
        pros: ['Exploration driven by curiosity', 'Clever time loop'],
        cons: ['Little direction', 'Some frustrating controls'],
        summary: 'A space exploration mystery set in a repeating 22-minute loop.',
    },
    {
        gameName: 'Return of the Obra Dinn',
        rating: 9.1,
        pros: ['Original deduction gameplay', 'Distinctive art style'],
        cons: ['Can be hard to make progress'],
        summary: "A detective game about solving the fate of a ship's crew.",
    },

    // Horror
    {
        gameName: 'Resident Evil 4',
        rating: 9.2,
        pros: ['Tense combat', 'Strong pacing'],
        cons: ['Inventory management can slow things down'],
        summary: 'A survival horror action game with constant pressure.',
    },
    {
        gameName: 'Alien: Isolation',
        rating: 8.7,
        pros: ['Atmosphere', 'Unpredictable alien'],
        cons: ['Long campaign', 'Trial-and-error moments'],
        summary: 'A stealth horror game about hiding from a single deadly creature.',
    },

    // Action
    {
        gameName: 'God of War',
        rating: 9.3,
        pros: ['Cinematic story', 'Satisfying combat'],
        cons: ['Backtracking'],
        summary: 'An action adventure about a father and son on a mythic journey.',
    },
    {
        gameName: 'Sekiro: Shadows Die Twice',
        rating: 9.0,
        pros: ['Precise sword combat', 'Memorable bosses'],
        cons: ['Very high difficulty'],
        summary: 'A demanding action game built around parrying and timing.',
    },

    // Platformer
    {
        gameName: 'Celeste',
        rating: 9.2,
        pros: ['Tight controls', 'Heartfelt story', 'Assist mode'],
        cons: ['Hard optional levels'],
        summary: 'A precision platformer about climbing a mountain and self-doubt.',
    },

    // Metroidvania
    {
        gameName: 'Hollow Knight',
        rating: 9.2,
        pros: ['Huge interconnected world', 'Atmosphere', 'Challenging bosses'],
        cons: ['Easy to get lost'],
        summary: 'A large hand-drawn Metroidvania with demanding combat.',
    },
]
