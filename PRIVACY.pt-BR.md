# Política de privacidade

[English](PRIVACY.md)

O Agent Hive roda na sua máquina. Ele não tem conta nem servidor próprio. Ele pode enviar dados de uso para ajudar quem o mantém a ver onde ele demora ou falha. Isso é a telemetria, e **ela fica desligada até você ligar**.

## Quem é responsável

Dennys Azevedo, que mantém o Agent Hive. Escreva para `hive_privacy@proton.me`, um endereço usado só para privacidade.

## O que é enviado, e só depois do seu sim

Um registro por evento, da lista abaixo. Nada fora da lista é enviado: o código confere cada evento com ela e descarta os que não cabem.

Todo evento leva:

| Campo | O que é |
|---|---|
| `distinct_id` | um id aleatório desta instalação, criado quando você diz sim pela primeira vez |
| `uuid`, `timestamp` | o id aleatório do próprio evento e a hora dele |
| `app_version`, `platform`, `arch`, `os_release` | a versão do Hive e o sistema em que ele roda, com a versão completa, que num kernel compilado por você é o nome que você deu a ele |
| `hive_session` | um id aleatório, novo cada vez que o Hive inicia e quando você exclui o seu id |
| `$geoip_disable` | sempre ligado: pede que não se procure a localização |

Um evento pode levar também `task`, `activity` e `agent_session`, códigos feitos com um segredo que nunca sai da sua máquina, então dizem que dois eventos são da mesma tarefa, e não qual; `attempt`, quantas vezes a etapa rodou; e `run_kind`, como a execução começou.

| Evento | Campos | Por quê |
|---|---|---|
| `stage.ended` | `stage`, `duration_ms`, `waited_ms`, `outcome`, `agent`, `models`, `tokens`, `subagent_tokens`, `tool_count` | onde as etapas demoram, custam caro ou falham |
| `free_session.ended` | `duration_ms`, `agent`, `models`, `tokens`, `subagent_tokens` | como são usadas as sessões fora de um fluxo |
| `question.answered` | `kind`, `outcome`, `duration_ms` | quanto os agentes esperam por uma pessoa |
| `permission.answered` | `outcome`, `duration_ms` | quanto os agentes esperam por uma pessoa |
| `run.takeover` | `outcome`, `duration_ms` | com que frequência uma pessoa assume uma execução |
| `approval.granted` | `duration_ms` | quanto uma aprovação espera |
| `approval.rejected` | `duration_ms` | com que frequência o trabalho volta |
| `approval.extended` | `duration_ms` | se as aprovações têm tempo suficiente |
| `approval.expired` | `duration_ms` | se as aprovações têm tempo suficiente |
| `ci.ended` | `verdict`, `duration_ms` | quanto o CI segura uma tarefa, e se ele passa |
| `evaluate.ended` | `verdict`, `duration_ms` | se as avaliações passam ou quebram |
| `run.spawn_failed` | `code` | por que um agente não inicia |
| `run.api_error` | `error`, `action`, `failure`, `wait_ms` | como o Hive lida com uma falha no serviço de um agente |
| `pr.opened` | nenhum | se as tarefas chegam a um pull request |
| `pr.state` | `state`, `since_opened_ms`, `since_stage_started_ms` | se os pull requests são aceitos, e em quanto tempo |
| `memory.changed` | `action`, `kind`, `by`, `entries`, `used` | se a memória do workspace é mantida em dia |
| `memory.recalled` | `kind`, `uses` | se as lições são lidas |
| `hive.booted` | `duration_ms` | quanto o Hive leva para abrir |

O nome de uma etapa só vai quando é um dos que vêm com o Hive; qualquer outro vai como `custom`. Um modelo só vai com o nome público dele; qualquer outro vai como `other`. O tempo que um pull request ficou aberto vai em horas inteiras. Mesmo assim, os horários dos seus eventos poderiam ser comparados com o que o GitHub mostra de um pull request público, e apontar para ele.

## O que nunca é enviado

Prompts, código, diffs, nomes de repositórios ou de branches, caminhos de arquivos, títulos de issues e tokens de API. Nem qualquer outro nome que você escreveu, como o de um workspace ou de um comando, nem o número de um pull request.

## Para onde vai

Para o PostHog, que guarda os dados na União Europeia em nome de quem mantém o Hive. Se você está fora da União Europeia, no Brasil por exemplo, isso é uma transferência internacional. O PostHog vê o seu endereço IP enquanto a conexão dura, e está configurado para não guardá-lo. Os eventos são guardados por um ano e depois excluídos. Eles não são vendidos nem usados para publicidade.

A base legal é o seu consentimento.

## Como ver, voltar atrás e excluir

- **Ver.** Configurações › app › telemetria mostra cada evento com o texto exato que foi enviado. A sua máquina guarda 90 dias, até 10.000 eventos, no arquivo `telemetry.sqlite` da pasta do Hive (`~/.config/agent-hive`, se você não mudou): para exportá-los, encerre o Hive e copie esse arquivo. A partir de um clone do repositório, `hive telemetry show` imprime todos.
- **Voltar atrás.** Desligue a chave no mesmo lugar. O envio para na hora, e os eventos que ainda não tinham saído são excluídos.
- **Excluir daqui.** "excluir id e histórico…", no mesmo lugar, tira o id e o histórico da sua máquina.
- **Excluir o que já foi recebido.** Escreva para o endereço acima com o id da sua instalação, que o mesmo cartão mostra. Copie o id antes de excluí-lo: sem ele não há como saber quais eventos são seus. Você também pode pedir uma cópia deles.

## Desligar de vez

Defina `DO_NOT_TRACK=1` ou `AGENT_HIVE_TELEMETRY_DISABLED=1` no ambiente do Hive, e ele nunca envia, diga o que disser em Configurações. Ele também nunca envia em CI, nem a partir de uma cópia que você mesmo compilou. Um app aberto pelo Dock ou por um menu da área de trabalho não vê variáveis definidas no arquivo de inicialização de um shell; sem um sim seu, nada é enviado ali também.

## Mudanças

Se a lista crescer, o seu sim anterior deixa de valer: o Hive para de enviar até você dizer sim à lista nova.
