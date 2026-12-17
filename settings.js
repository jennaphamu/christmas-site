/* Everything you are likely to change is in this file.
   Change the words between the quote marks, save, and the site updates. */
const SETTINGS = {
  title: "Merry Christmas",   // your album title
  artist: "Jen",              // the name people see
  stripLine: "from Jen",      // small line at the bottom of each photo strip
  listenLink: "",             // Spotify or Apple Music link. Empty hides the button
  songs: [
    // file: put the mp3 in the songs folder, then write "songs/your-file.mp3"
    // photo: any square picture in the photos folder
    { name: "Underneath the Tree", file: "songs/underneath-the-tree.mp3", photo: "photos/tree.jpg" },
    { name: "Mistletoe",           file: "songs/mistletoe.mp3", photo: "photos/heart.jpg" },
    { name: "Santa Baby",          file: "songs/santa-baby.mp3", photo: "photos/gold.jpg" },
    { name: "Feliz Navidad",       file: "songs/feliz-navidad.mp3", photo: "photos/plaza.jpg" },
    { name: "I'll Be Home",        file: "songs/ill-be-home.mp3", photo: "photos/studio.jpg" }
  ]
};
