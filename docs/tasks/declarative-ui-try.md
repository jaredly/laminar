Let's try doing the declarative-ui stuff.
Here's what I'm imagining:

let component = (state) => {
  H.div(
    {},
    ["Current value ${state.count}",
    H.button({onClick: (~ctx) => {
      ctx.state.count = ctx.state.count + 1
      Ctx.render(~ctx)
      sleep(100) // async
      ctx.state.count = ctx.state.count - 1
      // render after handler is automatic
    }}, ["Hello"]])
  )
}

[Implementation and results for the two handler models](../done/declarative-ui-plan.md)
