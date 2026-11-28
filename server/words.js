// Small profanity check for player and game names. Matches whole words and common letter swaps.
const BAD = ['fuck', 'shit', 'cunt', 'bitch', 'bastard', 'dick', 'cock', 'pussy', 'wank', 'wanker', 'twat', 'slut', 'whore',
  'nigger', 'nigga', 'faggot', 'fag', 'retard', 'porn', 'sex', 'nude', 'nudes', 'penis', 'vagina', 'boobs', 'tits', 'arse', 'asshole', 'bollocks', 'prick', 'motherfucker'];

function normalise(s) {
  return String(s).toLowerCase()
    .replace(/[@4]/g, 'a').replace(/3/g, 'e').replace(/[1!|]/g, 'i').replace(/0/g, 'o').replace(/[$5]/g, 's').replace(/7/g, 't');
}

function isProfane(s) {
  const n = normalise(s);
  const squashed = n.replace(/[^a-z]/g, '');
  const words = n.split(/[^a-z]+/).filter(Boolean);
  return BAD.some(b => words.includes(b) || (b.length >= 5 && squashed.includes(b)));
}

module.exports = { isProfane };
