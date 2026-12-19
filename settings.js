/* Everything you are likely to change is in this file.
   Change the words between the quote marks, save, and the site updates. */
const SETTINGS = {
  title: "daydreaming december",  // your album title
  byline: "by jenna & friends",   // small line under the title by the baby photo
  artist: "jenna & friends",      // shown with the song on the phone's lock screen
  shareUrl: "https://uphealthmovement.com",  // the link the "send to a friend" button shares
  stripLine: "from jenna xoxo",   // small line at the bottom of each photo strip
  songsVersion: "final-1",  // change this whenever you replace the song files, so visitors get the new ones instead of old saved copies
  songsNote: "songs coming soon",  // shown by the tracklist while any song has no mp3. Empty hides it
  listenLink: "",                 // Spotify or Apple Music link. Empty hides the button
  albumApi: "https://daydreaming-album.jennaphamu.workers.dev",  // the shared album's Worker address (https://….workers.dev). Empty turns the album off

  // the folded letter between the record player and the photobooth.
  // Line breaks are kept exactly as typed between the backticks.
  letterLabel: "a note from jenna",
  letter: `This project has been a dream of mine since undergrad. I guess I tucked it away to focus on school and life…

But that dream was reignited on a drive home from UCLA, all because I wanted to prove my brother wrong. btw, Josh, I didn't have to wait until next year to release a Christmas album. >.<

Throughout this project, I learned how far a little courage and the support of friends can take me <33

This album wouldn't have been possible without everyone who poured their time, love, and energy into bringing it to life.

Made with immense love, a bit of xmas magic, and all for funsies!

I hope you love listening to it as much as I loved making it.

With love,
Jenna ♡`,

  // credits in small handwriting under the sign-off. Any line left empty is hidden.
  credits: {
    sungByLabel: "sung by",
    sungBy: ["jenna", "matt", "christie", "karen", "kate", "angela", "dq", "zalli", "junnon", "christine", "trisha"],
    producedBy: "produced by rob",
    studio: "soundtek studios",
    closing: "thank you for making this with me ♡"
  },

  songs: [
    // file: put the mp3 in the songs folder, then write "songs/your-file.mp3"
    // photo: any square picture in the photos folder
    { name: "underneath the tree", file: "songs/underneath-the-tree.mp3", start: 1.3, photo: "photos/1-underneath-the-tree.jpg" },
    { name: "santa baby",          file: "songs/santa-baby.mp3",          photo: "photos/2-santa-baby.jpg" },
    { name: "mistletoe",           file: "songs/mistletoe.mp3",           photo: "photos/3-mistletoe.jpg" },
    { name: "i'll be home",        file: "songs/ill-be-home.mp3",         photo: "photos/4-ill-be-home.jpg" },
    { name: "feliz navidad",       file: "songs/feliz-navidad.mp3",       photo: "photos/5-feliz-navidad.jpg" }
  ]
};
