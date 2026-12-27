// APWA Northern Nevada Branch: monthly newsletter
//
// Retired: the newsletter is now built on the board page's Email tab (README: Monthly newsletter). This keeps a menu in
// the APWA Members Google Sheet that says so. The Email tab still reads the "Images folder" row of this Sheet's
// Newsletter tab, and the pictures in that folder, so keep both. The old script is in this file's git history.

const NL_BOARD = 'https://apwann.org/board/#email';

function onOpen() {
  SpreadsheetApp.getUi().createMenu('APWA Newsletter').addItem('Where did the newsletter go?', 'nlMoved').addToUi();
}

function nlMoved() {
  SpreadsheetApp.getUi().alert('The newsletter has moved', 'Build it on the board page, on the Email tab: ' + NL_BOARD
    + '\n\nPlease keep the Newsletter tab here: its "Images folder" row tells the board where the pictures are.', SpreadsheetApp.getUi().ButtonSet.OK);
}
