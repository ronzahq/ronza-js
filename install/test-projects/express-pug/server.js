import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

const projectFolder = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT) || 3000;

const app = express();
app.set('views', path.join(projectFolder, 'views'));
app.set('view engine', 'pug');

app.get('/', function showHome(request, response) {
    response.render('index', { title: 'Acme Coffee: the Pro mug (Express)' });
});

app.get('/about', function showAbout(request, response) {
    response.render('about', { title: 'About Acme Coffee' });
});

app.listen(port, '127.0.0.1', function onListening() {
    console.log(`Listening on http://127.0.0.1:${port}`);
});
