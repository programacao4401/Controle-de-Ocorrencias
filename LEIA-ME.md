# Controle de Ocorrências (PWA com sincronização pelo Google Drive)

App para registrar ocorrências e intervenções de máquinas. Funciona no celular como um app instalado, abre sem internet e sincroniza os dados entre vários aparelhos por uma pasta no Google Drive.

**Nenhum dado da empresa fica nestes arquivos.** Os registros ficam só no aparelho e no arquivo `ocorrencias.json` dentro da pasta "Controle de Ocorrencias" do Drive da conta que fizer login.

## Arquivos

| Arquivo | Para quê |
| --- | --- |
| `index.html` | O app |
| `config.js` | **Único arquivo para editar**: ID do cliente do Google |
| `drive-sync.js` | Login e sincronização com o Drive |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Instalação e uso sem internet |

## Passo a passo

### 1. Publicar os arquivos (precisa ser HTTPS)

Escolha uma opção:

- **Netlify (mais rápido):** em app.netlify.com/drop, arraste a pasta com estes arquivos. Você recebe um endereço como `https://nome-aleatorio.netlify.app`.
- **GitHub Pages:** crie um repositório, envie os arquivos, e em Settings > Pages escolha "Deploy from a branch" (branch `main`, pasta `/ (root)`). O endereço fica `https://SEU-USUARIO.github.io/NOME-DO-REPOSITORIO/`.

Anote o endereço. A **origem** (usada no passo 2) é só o início dele, sem caminho: `https://nome-aleatorio.netlify.app` ou `https://SEU-USUARIO.github.io`.

### 2. Criar o ID do cliente no Google Cloud

Faça com a conta Google que será dona da pasta (os nomes dos menus podem variar um pouco).

1. Acesse console.cloud.google.com e crie um projeto.
2. Em "APIs e serviços" > "Biblioteca", ative a **Google Drive API**.
3. Configure a tela de consentimento OAuth como **Externo**, preencha nome do app e e-mail de suporte, adicione a permissão `.../auth/drive.file` e inclua a sua conta como usuário de teste.
4. Mude o status do app para **Em produção**. Se ficar em "Teste", o login expira a cada 7 dias. Como a permissão `drive.file` é a mais restrita, não é preciso passar pela verificação do Google; o aviso "app não verificado" pode aparecer no primeiro login e não impede o uso.
5. Em "Credenciais", crie um **ID do cliente OAuth**, tipo "Aplicativo da Web", e em "Origens JavaScript autorizadas" coloque a origem do passo 1.
6. Copie o ID do cliente (termina em `.apps.googleusercontent.com`).

### 3. Preencher o config.js

Abra `config.js`, troque `COLE_AQUI_O_ID_DO_CLIENTE` pelo ID copiado e publique o arquivo de novo.

### 4. Instalar nos celulares

- **Android (Chrome):** menu ⋮ > "Instalar app" (ou "Adicionar à tela inicial").
- **iPhone (Safari):** Compartilhar > "Adicionar à Tela de Início".

Abra o app e toque em **Entrar com Google** no topo, usando a mesma conta em todos os aparelhos.

### 5. Carregar os dados atuais (só uma vez, em um aparelho)

Na tela inicial do app, toque em **Restaurar backup** e escolha o arquivo `backup_inicial.json` (entregue à parte). Depois toque em Sincronizar. Os outros aparelhos recebem os dados ao entrar com o Google.

## Como a sincronização funciona

- Cada registro guarda a data da última alteração. Ao sincronizar, vale a alteração **mais recente** de cada registro.
- Sincroniza ao abrir o app, ao voltar para ele, ao recuperar a internet, alguns segundos depois de cada alteração e a cada minuto enquanto ele está aberto e conectado.
- Sem internet, tudo fica salvo no aparelho e é enviado na próxima vez.
- A permissão `drive.file` só enxerga a pasta e o arquivo criados pelo próprio app. O resto do seu Drive não é acessado.
- Se trocar o ID do cliente por outro, o app não enxerga mais os arquivos criados com o anterior e cria uma pasta nova.
- Se dois aparelhos editarem o **mesmo** registro ao mesmo tempo, fica a versão salva por último.

## Problemas comuns

- **"falta o ID do cliente em config.js":** o passo 3 não foi feito ou o arquivo antigo está em cache; feche e abra o app.
- **Erro `redirect_uri_mismatch` ou `origin_mismatch` no login:** a origem cadastrada no passo 2 não é igual ao endereço do app (confira `https`, e se não há barra ou caminho no fim).
- **Erro dizendo que a Drive API não foi usada ou está desativada:** o passo 2.2 não foi concluído.
- **Pede login toda vez que abre:** o login do Google dura cerca de uma hora e a renovação automática pode ser bloqueada pelo navegador; toque em "Entrar com Google" para reconectar.
- **Backup manual:** os botões "Salvar backup" e "Restaurar backup" continuam funcionando e são uma boa cópia de segurança.

## Observações

- A senha de exclusão de registros está escrita em `index.html` (constante `SENHA_EXCLUSAO`). Ela evita exclusão por engano, mas não é um mecanismo de segurança, porque o código do site é público. A proteção dos dados é o login Google.
- A geração do relatório Excel usa uma biblioteca baixada de cdnjs.cloudflare.com na primeira abertura; depois fica guardada para uso sem internet.

## Versão 2 (dezembro/2026)

- **Login mantido**: o acesso ao Google fica guardado no aparelho. Por cerca de 1 hora após cada login ou renovação, o app sincroniza sozinho. Depois disso, basta tocar em **Sincronizar**: o Google renova o acesso com a mesma conta, sem pedir senha (a janela abre e fecha sozinha). As alterações feitas nesse meio-tempo ficam salvas no aparelho.
- **Fotos**: a ocorrência macro e cada intervenção aceitam fotos (câmera ou galeria). As fotos são reduzidas para no máximo 1600 px, ficam no aparelho e vão para a subpasta `fotos` dentro de "Controle de Ocorrencias" no Drive. Os outros celulares baixam as fotos na sincronização.
- **Relatórios Word**: "Relatório Word (Geral)" na tela inicial e "Relatório Word desta ocorrência" dentro de cada ocorrência. Cada ocorrência macro começa em página nova, e cada intervenção fica em uma página própria, com as fotos.
- O "Salvar backup" continua salvando só os textos; as fotos ficam guardadas no Drive.

Arquivos novos: `fotos.js`, `relatorio-word.js`, `jszip.min.js`.

## Versão 3

- **Etapa** obrigatória em cada intervenção: Início/Setup, Desenvolvimento ou Conclusão. A ocorrência macro mostra a "Etapa atual", que é a da intervenção registrada mais recentemente.
- Os relatórios Word e Excel incluem a etapa. No Word, cada intervenção fica em uma página com o título "Intervenção N de M · Etapa", seguida do texto e das fotos dela.

## Versão 5

- **Pasta "Ocorrências finalizadas"**: a tela inicial mostra só as ocorrências abertas. As encerradas (inclusive as antigas) ficam na pasta, da mais recente para a mais antiga, com busca. Uma ocorrência encerrada por engano pode ser reaberta pelo botão "Reabrir Ocorrência".
- **Botão Voltar do celular**: fecha a foto ampliada ou o formulário aberto, ou volta uma tela. Só na tela inicial ele fecha o app.
