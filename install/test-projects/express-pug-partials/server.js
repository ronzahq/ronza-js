import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const projectFolder = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3000;

/** Each address and the template it shows. Every template is a whole page: there is no layout. */
const pages = {
    '/': 'index',
    '/pricing': 'pricing',
    '/about': 'about',
    '/blog': 'blog/index',
    '/blog/first-post': 'blog/first-post',
    '/help': 'help/index',
    '/account': 'account/index',
    '/account/settings': 'account/settings',
    '/status': 'status',
};

const app = express();
app.set('views', path.join(projectFolder, 'views'));
app.set('view engine', 'pug');
app.use(express.static(path.join(projectFolder, 'public')));

for (const [address, template] of Object.entries(pages)) {
    app.get(address, function showPage(request, response) {
        response.render(template);
    });
}

app.listen(port, '127.0.0.1', function onListening() {
    console.log(`Listening on http://127.0.0.1:${port}`);
});
